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

    private synchronized File ensureModelFiles() throws Exception {
        if (modelDir != null && new File(modelDir, ".sedici-ready").exists()) return modelDir;
        File root = new File(getContext().getFilesDir(), "sedici-vosk");
        File dir = new File(root, MODEL_NAME);
        File marker = new File(dir, ".sedici-ready");
        if (!marker.exists()) {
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
        cancelled.set(true);
        call.resolve();
    }

    @PluginMethod
    public void align(PluginCall call) {
        currentJob = executor.submit(() -> {
            Recognizer recognizer = null;
            try {
                cancelled.set(false);
                String pcmBase64 = call.getString("pcmBase64", "");
                int sampleRate = call.getInt("sampleRate", 16000);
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
        if (model != null) model.close();
        super.handleOnDestroy();
    }
}
