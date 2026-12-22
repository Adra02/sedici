package app.sedici.rap;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.nio.FloatBuffer;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;

/**
 * Separazione beat/voce completamente offline con UVR-MDX-NET Voc FT.
 * Modello MIT con attribuzione UVR (Anjok07, aufr33) e MDX-Net/KUIELab.
 * Parametri ufficiali UVR: 44.1 kHz stereo, n_fft 7680, hop 1024,
 * dim_f 3072, dim_t 256, compensate 1.021. Blocchi sovrapposti con
 * crossfade raised-cosine, checkpoint per blocco e cache per hash.
 */
@CapacitorPlugin(name = "SediciSeparation")
public class SediciSeparationPlugin extends Plugin {
    private static final String MODEL_ASSET = "separation/UVR-MDX-NET-Voc_FT.onnx";
    private static final String MODEL_NAME = "UVR-MDX-NET-Voc_FT.onnx";
    private static final long MODEL_BYTES = 66762490L;
    private static final String MODEL_SHA256 = "534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111";
    private static final int SAMPLE_RATE = 44100;
    private static final int N_FFT = 7680;
    private static final int HOP = 1024;
    private static final int DIM_F = 3072;
    private static final int DIM_T = 256;
    private static final int CHUNK = HOP * (DIM_T - 1);
    private static final int STEP = Math.round(CHUNK * 0.75f);
    private static final int FADE = CHUNK - STEP;
    private static final double COMPENSATE = 1.021;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private Future<?> currentJob;
    private OrtEnvironment environment;
    private OrtSession session;
    private File modelFile;
    private Job job;

    private static class Job {
        String id;
        String cacheKey;
        int frames;
        String quality;
        File dir;
        File input;
        File cacheDir;
    }

    private void progress(double ratio, String phase) {
        JSObject event = new JSObject();
        event.put("ratio", Math.max(0, Math.min(1, ratio)));
        event.put("phase", phase);
        notifyListeners("separationProgress", event);
    }

    private String safeId(String value) throws Exception {
        if (value == null || !value.matches("[A-Za-z0-9-]{16,80}"))
            throw new Exception("Identificativo lavoro non valido");
        return value;
    }

    private String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[128 * 1024];
            int read;
            while ((read = in.read(buffer)) > 0) digest.update(buffer, 0, read);
        }
        StringBuilder out = new StringBuilder();
        for (byte b : digest.digest()) out.append(String.format("%02x", b));
        return out.toString();
    }

    private synchronized File ensureModelFile() throws Exception {
        if (modelFile != null && modelFile.length() == MODEL_BYTES) return modelFile;
        File existingRoot = new File(getContext().getFilesDir(), "sedici-separation-model");
        File existing = new File(existingRoot, MODEL_NAME);
        File existingMarker = new File(existingRoot, ".sedici-ready");
        if (existing.length() == MODEL_BYTES && existingMarker.isFile()
                && MODEL_SHA256.equals(sha256(existing))) {
            modelFile = existing;
            return existing;
        }
        File root = new File(getContext().getFilesDir(), "sedici-separation-model");
        root.mkdirs();
        File target = new File(root, MODEL_NAME);
        File marker = new File(root, ".sedici-ready");
        if (!marker.exists() || target.length() != MODEL_BYTES) {
            progress(0.03, "Preparo il modello di separazione offline");
            File temp = new File(root, MODEL_NAME + ".tmp");
            try (InputStream in = getContext().getAssets().open(MODEL_ASSET);
                 FileOutputStream out = new FileOutputStream(temp)) {
                byte[] buffer = new byte[128 * 1024];
                int read;
                while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            }
            if (temp.length() != MODEL_BYTES || !MODEL_SHA256.equals(sha256(temp))) {
                temp.delete();
                throw new Exception("Modello di separazione incompleto o hash non valido nell'APK");
            }
            if (target.exists()) target.delete();
            if (!temp.renameTo(target)) throw new Exception("Non riesco a preparare il modello offline");
            try (FileOutputStream out = new FileOutputStream(marker)) {
                out.write((MODEL_NAME + ":" + MODEL_SHA256).getBytes("UTF-8"));
            }
        }
        modelFile = target;
        return target;
    }

    private synchronized OrtSession ensureSession() throws Exception {
        if (session == null) {
            progress(0.08, "Carico UVR-MDX-NET sul telefono");
            environment = OrtEnvironment.getEnvironment();
            int threads = Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors()));
            try (OrtSession.SessionOptions options = new OrtSession.SessionOptions()) {
                options.setIntraOpNumThreads(threads);
                options.setInterOpNumThreads(1);
                options.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
                session = environment.createSession(ensureModelFile().getAbsolutePath(), options);
            }
        }
        return session;
    }

    @PluginMethod
    public void prepareModel(PluginCall call) {
        currentJob = executor.submit(() -> {
            try {
                ensureSession();
                JSObject result = new JSObject();
                result.put("ready", true);
                result.put("model", MODEL_NAME);
                result.put("bytes", MODEL_BYTES);
                result.put("sha256", MODEL_SHA256);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Modello di separazione offline non disponibile: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void begin(PluginCall call) {
        try {
            Job next = new Job();
            next.id = safeId(call.getString("jobId", ""));
            next.cacheKey = safeId(call.getString("cacheKey", ""));
            next.frames = call.getInt("frames", 0);
            next.quality = "rapida".equals(call.getString("quality", "")) ? "rapida" : "professionale";
            if (next.frames < SAMPLE_RATE * 3 || next.frames > SAMPLE_RATE * 12 * 60)
                throw new Exception("Durata traccia fuori dai limiti sicuri (3 secondi - 12 minuti)");
            next.dir = new File(getContext().getCacheDir(), "sedici-separation-jobs/" + next.id);
            next.cacheDir = new File(getContext().getCacheDir(), "sedici-separation-cache/" + next.cacheKey);
            next.dir.mkdirs(); next.cacheDir.mkdirs();
            next.input = new File(next.dir, "input.pcm16");
            job = next;
            cancelled.set(false);
            pruneSeparationCache(next.cacheDir);
            boolean cached = new File(next.cacheDir, "done.txt").isFile()
                    && stemFile(next, "vocals").length() == (long) next.frames * 4
                    && stemFile(next, "beat").length() == (long) next.frames * 4;
            JSObject result = new JSObject();
            result.put("cached", cached);
            result.put("chunks", chunkStarts(next.frames).size());
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Non riesco ad avviare la separazione: " + e.getMessage(), e);
        }
    }

    private long folderBytes(File file) {
        if (file == null || !file.exists()) return 0;
        if (!file.isDirectory()) return file.length();
        long total = 0; File[] children = file.listFiles();
        if (children != null) for (File child : children) total += folderBytes(child);
        return total;
    }
    private void deleteTree(File file) {
        if (file.isDirectory()) { File[] c=file.listFiles(); if(c!=null) for(File x:c) deleteTree(x); }
        file.delete();
    }
    private void pruneSeparationCache(File keep) {
        try {
            File root = keep.getParentFile(); File[] dirs = root == null ? null : root.listFiles();
            if (dirs == null) return;
            java.util.Arrays.sort(dirs, (a,b)->Long.compare(a.lastModified(), b.lastModified()));
            long total = 0; for (File d: dirs) total += folderBytes(d);
            long limit = 700L*1024L*1024L;
            for (File d: dirs) {
                if (total <= limit) break;
                if (d.getCanonicalPath().equals(keep.getCanonicalPath())) continue;
                long bytes=folderBytes(d); deleteTree(d); total-=bytes;
            }
        } catch (Exception ignored) {}
    }
    private File stemFile(Job current, String stem) {
        return new File(current.cacheDir, stem + ".pcm16");
    }

    @PluginMethod
    public void writeChunk(PluginCall call) {
        try {
            if (job == null || !job.id.equals(safeId(call.getString("jobId", ""))))
                throw new Exception("Lavoro di separazione non attivo");
            long offset = call.getData().optLong("offset", -1L);
            byte[] data = Base64.decode(call.getString("dataBase64", ""), Base64.DEFAULT);
            if (offset < 0 || offset + data.length > (long) job.frames * 4)
                throw new Exception("Blocco audio fuori dai limiti");
            try (RandomAccessFile file = new RandomAccessFile(job.input, "rw")) {
                file.seek(offset);
                file.write(data);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Copia traccia non riuscita: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        try {
            String requested = call.getString("jobId", "");
            // Annulla solo il lavoro richiesto: un abort vecchio non deve
            // fermare una separazione nuova già partita.
            if (requested == null || requested.isEmpty()
                    || (job != null && job.id.equals(safeId(requested))))
                cancelled.set(true);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void finish(PluginCall call) {
        // Cache e checkpoint restano per ripresa; si rimuove solo l'input del job.
        try {
            if (job != null && job.id.equals(safeId(call.getString("jobId", ""))) && job.input != null)
                job.input.delete();
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void readStemChunk(PluginCall call) {
        try {
            if (job == null || !job.id.equals(safeId(call.getString("jobId", ""))))
                throw new Exception("Lavoro di separazione non attivo");
            String stem = "beat".equals(call.getString("stem", "")) ? "beat" : "vocals";
            long offset = call.getData().optLong("offset", -1L);
            int length = call.getInt("length", 0);
            File file = stemFile(job, stem);
            if (offset < 0 || length <= 0 || length > 96 * 1024 || offset + length > file.length())
                throw new Exception("Lettura stem fuori dai limiti");
            byte[] data = new byte[length];
            try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
                raf.seek(offset);
                raf.readFully(data);
            }
            JSObject result = new JSObject();
            result.put("dataBase64", Base64.encodeToString(data, Base64.NO_WRAP));
            result.put("bytes", length);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Lettura stem non riuscita: " + e.getMessage(), e);
        }
    }

    private List<Integer> chunkStarts(int frames) {
        List<Integer> starts = new ArrayList<>();
        for (int start = 0; start < frames; start += STEP) {
            starts.add(start);
            if (start + CHUNK >= frames) break;
        }
        return starts;
    }

    @PluginMethod
    public void process(PluginCall call) {
        final String requestedId;
        try { requestedId = safeId(call.getString("jobId", "")); }
        catch (Exception e) { call.reject(e.getMessage(), e); return; }
        currentJob = executor.submit(() -> {
            Job current = job;
            try {
                if (current == null || !current.id.equals(requestedId)) throw new Exception("Lavoro di separazione non attivo");
                if (cancelled.get()) throw new Exception("Separazione annullata");
                File vocalsFile = stemFile(current, "vocals");
                File beatFile = stemFile(current, "beat");
                File doneMarker = new File(current.cacheDir, "done.txt");
                List<Integer> starts = chunkStarts(current.frames);
                if (doneMarker.isFile() && vocalsFile.length() == (long) current.frames * 4 && beatFile.length() == (long) current.frames * 4) {
                    progress(0.86, "Uso la separazione già pronta dalla cache");
                    resolveProcess(call, current, starts.size(), starts.size());
                    return;
                }
                if (current.input.length() != (long) current.frames * 4)
                    throw new Exception("Traccia incompleta nel motore offline");
                ensureSession();
                int windowSize = CHUNK + STEP;
                float[][] vocalAcc = new float[2][windowSize];
                float[] weights = new float[windowSize];
                int windowStart = 0;
                int reused = 0;
                File vocalsTmp = new File(current.cacheDir, "vocals.pcm16.tmp");
                File beatTmp = new File(current.cacheDir, "beat.pcm16.tmp");
                try (RandomAccessFile input = new RandomAccessFile(current.input, "r");
                     RandomAccessFile vocalsOut = new RandomAccessFile(vocalsTmp, "rw");
                     RandomAccessFile beatOut = new RandomAccessFile(beatTmp, "rw")) {
                    vocalsOut.setLength((long) current.frames * 4);
                    beatOut.setLength((long) current.frames * 4);
                    for (int index = 0; index < starts.size(); index++) {
                        if (cancelled.get()) throw new Exception("Separazione annullata");
                        int start = starts.get(index);
                        int length = Math.min(CHUNK, current.frames - start);
                        File checkpoint = new File(current.cacheDir, "chunk-" + index + ".pcm16");
                        float[][] chunkVocals;
                        if (checkpoint.length() == (long) CHUNK * 4) {
                            chunkVocals = readPcm16(checkpoint, CHUNK);
                            reused++;
                            progress(0.12 + 0.68 * (index + 1.0) / starts.size(),
                                    "Riprendo blocco " + (index + 1) + " di " + starts.size());
                        } else {
                            float[][] mix = readInputChunk(current, start);
                            chunkVocals = separateChunk(mix, "professionale".equals(current.quality));
                            writePcm16(checkpoint, chunkVocals, CHUNK);
                            progress(0.12 + 0.68 * (index + 1.0) / starts.size(),
                                    "Separo beat e voce · blocco " + (index + 1) + " di " + starts.size());
                        }
                        boolean first = index == 0;
                        boolean last = index == starts.size() - 1;
                        int offset = start - windowStart;
                        for (int i = 0; i < length; i++) {
                            float w = (float) overlapWeight(i, CHUNK, FADE, first, last);
                            if (w == 0) continue;
                            weights[offset + i] += w;
                            vocalAcc[0][offset + i] += chunkVocals[0][i] * w;
                            vocalAcc[1][offset + i] += chunkVocals[1][i] * w;
                        }
                        int flushTo = last ? current.frames : starts.get(index + 1);
                        flushSeparationWindow(input, vocalsOut, beatOut, vocalAcc, weights, windowStart, flushTo);
                        int shift = flushTo - windowStart;
                        if (shift > 0 && !last) {
                            int remain = windowSize - shift;
                            for (int ch = 0; ch < 2; ch++) {
                                System.arraycopy(vocalAcc[ch], shift, vocalAcc[ch], 0, remain);
                                Arrays.fill(vocalAcc[ch], remain, windowSize, 0f);
                            }
                            System.arraycopy(weights, shift, weights, 0, remain);
                            Arrays.fill(weights, remain, windowSize, 0f);
                            windowStart = flushTo;
                        }
                    }
                }
                if (vocalsFile.exists()) vocalsFile.delete();
                if (beatFile.exists()) beatFile.delete();
                if (!vocalsTmp.renameTo(vocalsFile) || !beatTmp.renameTo(beatFile))
                    throw new Exception("Salvataggio stem non riuscito");
                try (FileOutputStream marker = new FileOutputStream(doneMarker)) {
                    marker.write((current.cacheKey + ":" + current.frames).getBytes("UTF-8"));
                }
                progress(0.86, "Separazione completata");
                resolveProcess(call, current, starts.size(), reused);
            } catch (OutOfMemoryError e) {
                call.reject("Memoria insufficiente per separare questa traccia: chiudi altre app o usa una traccia più corta.");
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    private void flushSeparationWindow(RandomAccessFile input, RandomAccessFile vocalsOut,
            RandomAccessFile beatOut, float[][] vocalAcc, float[] weights,
            int windowStart, int flushTo) throws Exception {
        int count = flushTo - windowStart;
        if (count <= 0) return;
        byte[] raw = new byte[count * 4];
        byte[] vocalsRaw = new byte[count * 4];
        byte[] beatRaw = new byte[count * 4];
        input.seek((long) windowStart * 4);
        input.readFully(raw);
        for (int i = 0; i < count; i++) {
            float denom = Math.max(1e-6f, weights[i]);
            for (int ch = 0; ch < 2; ch++) {
                int pos = (i * 2 + ch) * 2;
                float mix = (short) ((raw[pos] & 0xff) | (raw[pos + 1] << 8)) / 32768f;
                float vocal = vocalAcc[ch][i] / denom;
                float beat = (float) (mix - vocal * COMPENSATE);
                short vv = (short) Math.round(Math.max(-1, Math.min(1, vocal)) * 32767);
                short bb = (short) Math.round(Math.max(-1, Math.min(1, beat)) * 32767);
                vocalsRaw[pos] = (byte) (vv & 0xff); vocalsRaw[pos + 1] = (byte) ((vv >> 8) & 0xff);
                beatRaw[pos] = (byte) (bb & 0xff); beatRaw[pos + 1] = (byte) ((bb >> 8) & 0xff);
            }
        }
        vocalsOut.seek((long) windowStart * 4); vocalsOut.write(vocalsRaw);
        beatOut.seek((long) windowStart * 4); beatOut.write(beatRaw);
    }

    private void resolveProcess(PluginCall call, Job current, int chunks, int reused) {
        JSObject result = new JSObject();
        result.put("chunks", chunks);
        result.put("reusedChunks", reused);
        result.put("frames", current.frames);
        result.put("engine", "UVR-MDX-NET Voc FT · ONNX Runtime Android · offline");
        call.resolve(result);
    }

    private double overlapWeight(int index, int chunkLength, int fade, boolean first, boolean last) {
        double w = 1;
        if (!first && index < fade) w *= 0.5 - 0.5 * Math.cos(Math.PI * index / fade);
        if (!last && index >= chunkLength - fade) {
            double x = (index - (chunkLength - fade)) / (double) fade;
            w *= 0.5 + 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, x)));
        }
        return w;
    }

    private float[][] readInputChunk(Job current, int start) throws Exception {
        float[][] out = new float[2][CHUNK];
        int available = Math.min(CHUNK, current.frames - start);
        byte[] raw = new byte[available * 4];
        try (RandomAccessFile input = new RandomAccessFile(current.input, "r")) {
            input.seek((long) start * 4);
            input.readFully(raw);
        }
        for (int i = 0; i < available; i++) for (int ch = 0; ch < 2; ch++) {
            int p = (i * 2 + ch) * 2;
            out[ch][i] = (short) ((raw[p] & 0xff) | (raw[p + 1] << 8)) / 32768f;
        }
        return out;
    }

    private float[][] readPcm16(File file, int frames) throws Exception {
        float[][] out = new float[2][frames];
        byte[] raw = new byte[frames * 4];
        try (RandomAccessFile raf = new RandomAccessFile(file, "r")) { raf.readFully(raw); }
        for (int i = 0; i < frames; i++) for (int ch = 0; ch < 2; ch++) {
            int p = (i * 2 + ch) * 2;
            out[ch][i] = (short) ((raw[p] & 0xff) | (raw[p + 1] << 8)) / 32768f;
        }
        return out;
    }

    private void writePcm16(File file, float[][] pcm, int frames) throws Exception {
        File temp = new File(file.getParentFile(), file.getName() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(temp)) {
            byte[] raw = new byte[8192 * 4];
            int frame = 0;
            while (frame < frames) {
                int count = Math.min(8192, frames - frame);
                for (int i = 0; i < count; i++) for (int ch = 0; ch < 2; ch++) {
                    float s = Math.max(-1, Math.min(1, pcm[ch][frame + i]));
                    short v = (short) Math.round(s * 32767);
                    int p = (i * 2 + ch) * 2;
                    raw[p] = (byte) (v & 0xff);
                    raw[p + 1] = (byte) ((v >> 8) & 0xff);
                }
                out.write(raw, 0, count * 4);
                frame += count;
            }
        }
        if (file.exists()) file.delete();
        if (!temp.renameTo(file)) throw new Exception("Salvataggio stem non riuscito");
    }

    private float[][] separateChunk(float[][] mix, boolean inversion) throws Exception {
        float[][] first = runMdx(mix, 1);
        if (!inversion) return first;
        if (cancelled.get()) throw new Exception("Separazione annullata");
        float[][] inverted = runMdx(mix, -1);
        float[][] out = new float[2][CHUNK];
        for (int ch = 0; ch < 2; ch++)
            for (int i = 0; i < CHUNK; i++)
                out[ch][i] = 0.5f * first[ch][i] - 0.5f * inverted[ch][i];
        return out;
    }

    private float[][] runMdx(float[][] mix, int sign) throws Exception {
        float[] input = new float[4 * DIM_F * DIM_T];
        double[] window = new double[N_FFT];
        for (int i = 0; i < N_FFT; i++) window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N_FFT);
        for (int ch = 0; ch < 2; ch++) {
            for (int frame = 0; frame < DIM_T; frame++) {
                double[] re = new double[N_FFT];
                double[] im = new double[N_FFT];
                int center = frame * HOP;
                for (int i = 0; i < N_FFT; i++) {
                    int at = reflect(center - N_FFT / 2 + i, CHUNK);
                    re[i] = sign * mix[ch][at] * window[i];
                }
                fft(re, im, 0, 1, N_FFT);
                for (int bin = 3; bin < DIM_F; bin++) {
                    input[((ch * 2) * DIM_F + bin) * DIM_T + frame] = (float) re[bin];
                    input[((ch * 2 + 1) * DIM_F + bin) * DIM_T + frame] = (float) im[bin];
                }
            }
        }
        String inputName = session.getInputNames().iterator().next();
        float[] output;
        try (OnnxTensor tensor = OnnxTensor.createTensor(environment, FloatBuffer.wrap(input),
                new long[]{1, 4, DIM_F, DIM_T});
             OrtSession.Result result = session.run(Collections.singletonMap(inputName, tensor))) {
            Object value = result.get(0).getValue();
            output = flattenOutput(value);
        }
        if (output.length != input.length) throw new Exception("Uscita modello separazione non valida");

        float[][] out = new float[2][CHUNK];
        float[] norm = new float[CHUNK];
        for (int ch = 0; ch < 2; ch++) {
            for (int frame = 0; frame < DIM_T; frame++) {
                double[] re = new double[N_FFT];
                double[] im = new double[N_FFT];
                for (int bin = 3; bin < DIM_F; bin++) {
                    re[bin] = output[((ch * 2) * DIM_F + bin) * DIM_T + frame];
                    im[bin] = output[((ch * 2 + 1) * DIM_F + bin) * DIM_T + frame];
                    re[N_FFT - bin] = re[bin];
                    im[N_FFT - bin] = -im[bin];
                }
                ifft(re, im);
                int center = frame * HOP;
                for (int i = 0; i < N_FFT; i++) {
                    int at = center - N_FFT / 2 + i;
                    if (at < 0 || at >= CHUNK) continue;
                    out[ch][at] += (float) (re[i] * window[i]);
                    if (ch == 0) norm[at] += (float) (window[i] * window[i]);
                }
            }
        }
        for (int i = 0; i < CHUNK; i++) {
            float denom = Math.max(1e-8f, norm[i]);
            out[0][i] /= denom;
            out[1][i] /= denom;
        }
        return out;
    }

    private float[] flattenOutput(Object value) throws Exception {
        if (value instanceof float[]) return (float[]) value;
        if (value instanceof float[][][][]) {
            float[][][][] a = (float[][][][]) value;
            float[] out = new float[4 * DIM_F * DIM_T];
            int p = 0;
            for (int plane = 0; plane < 4; plane++)
                for (int bin = 0; bin < DIM_F; bin++)
                    for (int frame = 0; frame < DIM_T; frame++)
                        out[p++] = a[0][plane][bin][frame];
            return out;
        }
        throw new Exception("Formato uscita ONNX non supportato");
    }

    private int reflect(int index, int length) {
        if (length <= 1) return 0;
        int period = 2 * (length - 1);
        int x = ((index % period) + period) % period;
        return x < length ? x : period - x;
    }

    private void ifft(double[] re, double[] im) {
        for (int i = 0; i < im.length; i++) im[i] = -im[i];
        fft(re, im, 0, 1, re.length);
        for (int i = 0; i < re.length; i++) {
            re[i] /= re.length;
            im[i] = -im[i] / re.length;
        }
    }

    /** FFT mixed-radix per 7680 = 2^9 * 3 * 5, senza librerie aggiuntive. */
    private void fft(double[] re, double[] im, int offset, int stride, int n) {
        if (n <= 1) return;
        int p = smallestFactor(n);
        int m = n / p;
        for (int r = 0; r < p; r++) fft(re, im, offset + r * stride, stride * p, m);
        double[] srcRe = new double[n];
        double[] srcIm = new double[n];
        for (int r = 0; r < p; r++)
            for (int j = 0; j < m; j++) {
                srcRe[r * m + j] = re[offset + (r + p * j) * stride];
                srcIm[r * m + j] = im[offset + (r + p * j) * stride];
            }
        for (int k = 0; k < n; k++) {
            double sumRe = 0, sumIm = 0;
            for (int r = 0; r < p; r++) {
                double angle = -2 * Math.PI * r * k / n;
                double wr = Math.cos(angle), wi = Math.sin(angle);
                double vr = srcRe[r * m + (k % m)];
                double vi = srcIm[r * m + (k % m)];
                sumRe += vr * wr - vi * wi;
                sumIm += vr * wi + vi * wr;
            }
            re[offset + k * stride] = sumRe;
            im[offset + k * stride] = sumIm;
        }
    }

    private int smallestFactor(int n) {
        for (int p = 2; p * p <= n; p++) if (n % p == 0) return p;
        return n;
    }

    @Override
    protected void handleOnDestroy() {
        cancelled.set(true);
        if (currentJob != null) currentJob.cancel(true);
        executor.shutdownNow();
        // Non chiudere sessione/environment mentre ONNX puo' ancora girare:
        // OrtEnvironment e' singleton e la chiusura in race puo' crashare.
        super.handleOnDestroy();
    }
}
