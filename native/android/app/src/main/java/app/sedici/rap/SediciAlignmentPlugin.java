package app.sedici.rap;

import android.content.res.AssetManager;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStreamReader;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;

/**
 * Riconoscimento parole completamente offline con Vosk italiano small.
 * La voce non lascia il telefono: PCM 16 kHz -> grammatica vincolata al
 * testo scelto -> parole con tempi e confidenza. L'allineamento barra per
 * barra e il gate anti-errore stanno nel layer TypeScript testato.
 */
@CapacitorPlugin(name = "SediciAlignment")
public class SediciAlignmentPlugin extends Plugin {
    private static final String MODEL_ASSET = "model-it";
    private static final String MODEL_NAME = "vosk-model-small-it-0.22";
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private Future<?> currentJob;
    private Model model;
    private File modelDir;
    private Set<String> lexicon;
    private File alignInput;
    private java.util.List<String> alignGrammar;
    private int alignSampleRate = 16000;
    private long alignTotalBytes;
    private String alignJobId;
    private boolean alignActive;
    private boolean alignRunning;

    private void progress(double ratio, String phase) {
        JSObject event = new JSObject();
        event.put("ratio", Math.max(0, Math.min(1, ratio)));
        event.put("phase", phase);
        notifyListeners("alignmentProgress", event);
    }

    private long copyAssetTree(AssetManager assets, String assetPath, File target) throws Exception {
        String[] children = assets.list(assetPath);
        if (children == null || children.length == 0) {
            target.getParentFile().mkdirs();
            long total = 0;
            try (InputStream in = assets.open(assetPath);
                 OutputStream out = new FileOutputStream(target)) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) > 0) {
                    out.write(buffer, 0, read);
                    total += read;
                }
            }
            return total;
        }
        target.mkdirs();
        long total = 0;
        for (String child : children) {
            total += copyAssetTree(assets, assetPath + "/" + child, new File(target, child));
        }
        return total;
    }

    private boolean modelFilesValid(File dir) {
        if (dir == null) return false;
        File marker = new File(dir, ".sedici-ready");
        return marker.isFile()
                && new File(dir, "am/final.mdl").length() > 1_000_000L
                && new File(dir, "graph/HCLr.fst").length() > 1_000_000L
                && new File(dir, "graph/Gr.fst").length() > 100_000L
                && folderBytes(dir) >= 50_000_000L;
    }

    private synchronized File ensureModelFiles() throws Exception {
        if (modelFilesValid(modelDir)) return modelDir;
        File root = new File(getContext().getFilesDir(), "sedici-vosk");
        File dir = new File(root, MODEL_NAME);
        File marker = new File(dir, ".sedici-ready");
        if (!modelFilesValid(dir)) {
            progress(0.03, "Preparo il modello italiano offline");
            if (dir.exists()) deleteTree(dir);
            dir.mkdirs();
            long bytes = copyAssetTree(getContext().getAssets(), MODEL_ASSET, dir);
            if (bytes < 50_000_000L) throw new Exception("Modello italiano incompleto nell'APK");
            try (FileOutputStream out = new FileOutputStream(marker)) {
                out.write((MODEL_NAME + ":" + bytes).getBytes("UTF-8"));
            }
        }
        modelDir = dir;
        return dir;
    }

    private void deleteTree(File file) {
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) for (File child : children) deleteTree(child);
        }
        file.delete();
    }

    private synchronized Model ensureModel() throws Exception {
        if (model == null) {
            File dir = ensureModelFiles();
            progress(0.12, "Carico il riconoscimento parole");
            model = new Model(dir.getAbsolutePath());
        }
        return model;
    }

    @PluginMethod
    public void prepareModel(PluginCall call) {
        currentJob = executor.submit(() -> {
            try {
                cancelled.set(false);
                ensureModel();
                JSObject result = new JSObject();
                result.put("ready", true);
                result.put("model", MODEL_NAME);
                result.put("bytes", folderBytes(modelDir));
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Modello italiano offline non disponibile: " + e.getMessage(), e);
            }
        });
    }

    private synchronized Set<String> ensureLexicon() {
        if (lexicon != null) return lexicon;
        Set<String> words = new HashSet<>();
        try {
            File wordsFile = new File(ensureModelFiles(), "graph/words.txt");
            if (wordsFile.isFile()) {
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(new FileInputStream(wordsFile), "UTF-8"))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        String trimmed = line.trim();
                        if (trimmed.length() == 0) continue;
                        words.add(trimmed.split("\\s+")[0]);
                    }
                }
            }
        } catch (Exception ignored) {
            // Senza lessico leggibile non inventiamo parole sconosciute:
            // l'allineamento TypeScript usa comunque copertura/confidenza.
            words.clear();
        }
        lexicon = words;
        return lexicon;
    }

    private long folderBytes(File file) {
        if (file == null || !file.exists()) return 0;
        if (!file.isDirectory()) return file.length();
        long total = 0;
        File[] children = file.listFiles();
        if (children != null) for (File child : children) total += folderBytes(child);
        return total;
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String requested = call.getString("jobId", "");
        if (requested == null || requested.isEmpty() || requested.equals(alignJobId)) {
            cancelled.set(true);
            if (!alignRunning) {
                alignActive = false;
                if (alignInput != null) alignInput.delete();
            }
        }
        call.resolve();
    }


    @PluginMethod
    public void alignBegin(PluginCall call) {
        try {
            if (alignActive) throw new Exception("Un altro allineamento è già in corso");
            String requestedJob = call.getString("jobId", "");
            if (requestedJob == null || !requestedJob.matches("[A-Za-z0-9-]{8,80}"))
                throw new Exception("Identificativo allineamento non valido");
            alignJobId = requestedJob;
            cancelled.set(false);
            alignSampleRate = call.getInt("sampleRate", 16000);
            if (alignSampleRate != 16000)
                throw new Exception("Il motore offline accetta PCM a 16 kHz");
            alignTotalBytes = call.getData().optLong("totalBytes", 0L);
            if (alignTotalBytes <= 0 || alignTotalBytes % 2 != 0
                    || alignTotalBytes > 16000L * 2 * 12 * 60)
                throw new Exception("Durata audio fuori dai limiti sicuri");
            JSArray grammarArray = call.getArray("grammar", new JSArray());
            if (grammarArray.length() > 2000)
                throw new Exception("Testo troppo lungo per la grammatica offline");
            alignGrammar = new ArrayList<>();
            long grammarChars = 0;
            for (int i = 0; i < grammarArray.length(); i++) {
                String phrase = grammarArray.optString(i, "").trim();
                if (phrase.length() > 200) throw new Exception("Frase grammatica troppo lunga");
                grammarChars += phrase.length();
                if (grammarChars > 100000) throw new Exception("Grammatica offline troppo grande");
                if (!phrase.isEmpty()) alignGrammar.add(phrase);
            }
            if (alignGrammar.isEmpty()) throw new Exception("Nessuna parola da riconoscere");
            File dir = new File(getContext().getCacheDir(), "sedici-alignment");
            dir.mkdirs();
            alignInput = new File(dir, "input.pcm16");
            if (alignInput.exists()) alignInput.delete();
            alignInput.createNewFile();
            alignActive = true;
            call.resolve();
        } catch (Exception e) {
            call.reject("Avvio allineamento non riuscito: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void alignWrite(PluginCall call) {
        try {
            if (!alignActive || alignInput == null || cancelled.get())
                throw new Exception("Allineamento non attivo o annullato");
            long offset = call.getData().optLong("offset", -1L);
            byte[] data = Base64.decode(call.getString("dataBase64", ""), Base64.DEFAULT);
            if (offset < 0 || data.length > 96 * 1024 || offset + data.length > alignTotalBytes)
                throw new Exception("Blocco audio fuori dai limiti del bridge");
            try (RandomAccessFile file = new RandomAccessFile(alignInput, "rw")) {
                file.seek(offset);
                file.write(data);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Copia audio non riuscita: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void alignFinish(PluginCall call) {
        String requestedJob = call.getString("jobId", "");
        if (!alignActive || requestedJob == null || !requestedJob.equals(alignJobId)) {
            call.reject("Allineamento non attivo o già sostituito");
            return;
        }
        alignRunning = true;
        currentJob = executor.submit(() -> {
            Recognizer recognizer = null;
            try {
                if (cancelled.get()) throw new Exception("Analisi annullata");
                if (alignInput == null || alignInput.length() != alignTotalBytes)
                    throw new Exception("Audio incompleto nel motore offline");
                Model loadedModel = ensureModel();
                Set<String> modelWords = ensureLexicon();
                List<String> grammar = new ArrayList<>(alignGrammar == null ? new ArrayList<>() : alignGrammar);
                Set<String> unknown = new HashSet<>();
                for (String phrase : grammar) {
                    if ("[unk]".equals(phrase)) continue;
                    for (String word : phrase.split("\\s+"))
                        if (!modelWords.isEmpty() && !modelWords.contains(word)) unknown.add(word);
                }
                if (!grammar.contains("[unk]")) grammar.add("[unk]");
                recognizer = new Recognizer(loadedModel, alignSampleRate, new JSONArray(grammar).toString());
                recognizer.setWords(true);
                JSONArray allWords = new JSONArray();
                StringBuilder allText = new StringBuilder();
                byte[] part = new byte[32000];
                long done = 0;
                try (FileInputStream in = new FileInputStream(alignInput)) {
                    int read;
                    while ((read = in.read(part)) > 0) {
                        if (cancelled.get()) { call.reject("Analisi annullata"); return; }
                        if (recognizer.acceptWaveForm(part, read))
                            appendResult(recognizer.getResult(), allWords, allText);
                        done += read;
                        progress(0.18 + 0.72 * Math.min(1, (double) done / Math.max(1, alignTotalBytes)), "Collego le parole al testo");
                    }
                }
                appendResult(recognizer.getFinalResult(), allWords, allText);
                // unknownWords reale senza words.txt: token [unk] segnalano
                // parole non riconosciute; il layer TS le mappa sul testo atteso.
                for (int i = 0; i < allWords.length(); i++) {
                    JSONObject w = allWords.optJSONObject(i);
                    if (w != null && "[unk]".equals(w.optString("word", ""))) unknown.add("[unk]");
                }
                JSObject result = new JSObject();
                result.put("words", allWords);
                result.put("text", allText.toString().trim());
                result.put("unknownWords", new JSONArray(new ArrayList<>(unknown)));
                result.put("engine", "Vosk Android offline");
                result.put("model", MODEL_NAME);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Riconoscimento parole non riuscito: " + e.getMessage(), e);
            } finally {
                if (recognizer != null) recognizer.close();
                if (alignInput != null) alignInput.delete();
                alignRunning = false;
                alignActive = false;
            }
        });
    }

    @PluginMethod
    public void align(PluginCall call) {
        currentJob = executor.submit(() -> {
            Recognizer recognizer = null;
            try {
                cancelled.set(false);
                String pcmBase64 = call.getString("pcmBase64", "");
                int sampleRate = call.getInt("sampleRate", 16000);
                if (sampleRate != 16000) throw new Exception("Il motore offline accetta PCM a 16 kHz");
                JSArray grammarArray = call.getArray("grammar", new JSArray());
                if (pcmBase64 == null || pcmBase64.length() == 0) {
                    call.reject("Audio vuoto: niente da allineare");
                    return;
                }
                Model loadedModel = ensureModel();
                Set<String> modelWords = ensureLexicon();
                List<String> grammar = new ArrayList<>();
                Set<String> unknown = new HashSet<>();
                for (int i = 0; i < grammarArray.length(); i++) {
                    String phrase = grammarArray.optString(i, "").trim();
                    if (phrase.length() == 0) continue;
                    grammar.add(phrase);
                    if (!"[unk]".equals(phrase)) {
                        for (String word : phrase.split("\\s+")) {
                            if (!modelWords.isEmpty() && !modelWords.contains(word)) {
                                unknown.add(word);
                            }
                        }
                    }
                }
                if (!grammar.contains("[unk]")) grammar.add("[unk]");
                JSONArray grammarJson = new JSONArray(grammar);
                recognizer = new Recognizer(loadedModel, sampleRate, grammarJson.toString());
                recognizer.setWords(true);

                progress(0.18, "Ascolto la take sul telefono");
                byte[] pcm = Base64.decode(pcmBase64, Base64.DEFAULT);
                JSONArray allWords = new JSONArray();
                StringBuilder allText = new StringBuilder();
                int chunk = 32000; // 1 secondo PCM16 a 16 kHz
                for (int offset = 0; offset < pcm.length; offset += chunk) {
                    if (cancelled.get()) {
                        call.reject("Analisi annullata");
                        return;
                    }
                    int length = Math.min(chunk, pcm.length - offset);
                    byte[] part = new byte[length];
                    System.arraycopy(pcm, offset, part, 0, length);
                    if (recognizer.acceptWaveForm(part, length)) {
                        appendResult(recognizer.getResult(), allWords, allText);
                    }
                    progress(0.18 + 0.72 * Math.min(1, (double) (offset + length) / pcm.length),
                        "Collego le parole al testo");
                }
                appendResult(recognizer.getFinalResult(), allWords, allText);
                progress(0.96, "Controllo le barre");

                JSObject result = new JSObject();
                result.put("words", allWords);
                result.put("text", allText.toString().trim());
                result.put("unknownWords", new JSONArray(new ArrayList<>(unknown)));
                result.put("engine", "Vosk Android offline");
                result.put("model", MODEL_NAME);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Riconoscimento parole non riuscito: " + e.getMessage(), e);
            } finally {
                if (recognizer != null) recognizer.close();
            }
        });
    }

    private void appendResult(String json, JSONArray allWords, StringBuilder allText) throws Exception {
        if (json == null || json.trim().length() == 0) return;
        JSONObject object = new JSONObject(json);
        String text = object.optString("text", "").trim();
        if (text.length() > 0) {
            if (allText.length() > 0) allText.append(' ');
            allText.append(text);
        }
        JSONArray words = object.optJSONArray("result");
        if (words == null) return;
        for (int i = 0; i < words.length(); i++) {
            JSONObject word = words.optJSONObject(i);
            if (word != null) allWords.put(word);
        }
    }

    @Override
    protected void handleOnDestroy() {
        cancelled.set(true);
        if (currentJob != null) currentJob.cancel(true);
        executor.shutdownNow();
        // Non chiudere il modello mentre un job nativo puo' ancora usarlo:
        // il processo/activity in chiusura lo rilascia senza use-after-close.
        super.handleOnDestroy();
    }
}
