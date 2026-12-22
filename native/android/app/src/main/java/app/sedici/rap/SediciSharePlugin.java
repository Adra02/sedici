package app.sedici.rap;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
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
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.WeakHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Import audio condivisi da altre app (WhatsApp, Telegram, File, ...).
 *
 * Contratto con MainActivity (generata dal workflow CI):
 *  - onCreate:  SediciSharePlugin.handleShareIntent(this, getIntent(), false)
 *  - onNewIntent: SediciSharePlugin.handleShareIntent(this, intent, true)
 *    Attenzione: BridgeActivity.load() chiama onNewIntent(getIntent()) anche
 *    a freddo, dentro super.onCreate(); MainActivity passa quindi
 *    fromNewIntent=false finche' onCreate non e' finito (flag bridgeReady).
 *  - dopo l'inoltro MainActivity fa setIntent(new Intent()) cosi' lo stesso
 *    share non viene riconsegnato a ogni ricreazione dell'activity.
 *
 * Sicurezza: si accettano solo URI content://, copiati subito nella cache
 * privata dell'app (il grant temporaneo puo' scadere), con limiti di
 * 20 file e 250 MB ciascuno. I nomi originali sono solo metadati per la UI:
 * su disco i file si chiamano <uuid>.audio, niente path traversal.
 * Nessun URI o contenuto viene loggato.
 */
@CapacitorPlugin(name = "SediciShare")
public class SediciSharePlugin extends Plugin {
    static final int MAX_FILES = 20;
    static final long MAX_FILE_BYTES = 250L * 1024L * 1024L;
    static final long MAX_TOTAL_PENDING_BYTES = 750L * 1024L * 1024L;
    static final int MAX_CHUNK_BYTES = 96 * 1024;
    private static final long PENDING_TTL_MS = 7L * 24L * 60L * 60L * 1000L;
    private static final long COLD_REDELIVERY_WINDOW_MS = 10L * 60L * 1000L;
    private static final String SHARE_DIR = "sedici-shared-audio";
    private static final String PREFS = "sedici-share";

    private static final Map<String, String> AUDIO_EXT_TO_MIME = new LinkedHashMap<>();
    static {
        AUDIO_EXT_TO_MIME.put("mp3", "audio/mpeg");
        AUDIO_EXT_TO_MIME.put("wav", "audio/wav");
        AUDIO_EXT_TO_MIME.put("wave", "audio/wav");
        AUDIO_EXT_TO_MIME.put("m4a", "audio/mp4");
        AUDIO_EXT_TO_MIME.put("m4b", "audio/mp4");
        AUDIO_EXT_TO_MIME.put("aac", "audio/aac");
        AUDIO_EXT_TO_MIME.put("ogg", "audio/ogg");
        AUDIO_EXT_TO_MIME.put("oga", "audio/ogg");
        AUDIO_EXT_TO_MIME.put("opus", "audio/opus");
        AUDIO_EXT_TO_MIME.put("flac", "audio/flac");
        AUDIO_EXT_TO_MIME.put("amr", "audio/amr");
        AUDIO_EXT_TO_MIME.put("awb", "audio/amr-wb");
        AUDIO_EXT_TO_MIME.put("3gp", "audio/3gpp");
        AUDIO_EXT_TO_MIME.put("3gpp", "audio/3gpp");
        AUDIO_EXT_TO_MIME.put("aif", "audio/aiff");
        AUDIO_EXT_TO_MIME.put("aiff", "audio/aiff");
        AUDIO_EXT_TO_MIME.put("caf", "audio/x-caf");
        AUDIO_EXT_TO_MIME.put("wma", "audio/x-ms-wma");
        AUDIO_EXT_TO_MIME.put("mid", "audio/midi");
        AUDIO_EXT_TO_MIME.put("midi", "audio/midi");
        AUDIO_EXT_TO_MIME.put("weba", "audio/webm");
    }

    private static final class SharedEntry {
        final String id;
        final String name;
        final String mime;
        final long size;
        final File file;

        SharedEntry(String id, String name, String mime, long size, File file) {
            this.id = id;
            this.name = name;
            this.mime = mime;
            this.size = size;
            this.file = file;
        }
    }

    // Stato statico: l'intent puo' arrivare prima che il plugin sia caricato
    // (avvio a freddo) o dopo la distruzione dell'activity; la coda e i file
    // in cache sopravvivono all'istanza del plugin.
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final Map<String, SharedEntry> PENDING =
        Collections.synchronizedMap(new LinkedHashMap<String, SharedEntry>());
    private static final List<String> LAST_ERRORS =
        Collections.synchronizedList(new ArrayList<String>());
    private static final Map<Intent, Boolean> HANDLED_INTENTS =
        Collections.synchronizedMap(new WeakHashMap<Intent, Boolean>());
    private static volatile SediciSharePlugin instance;
    private static volatile Context appContext;
    private static volatile boolean scannedCache;

    // ------------------------------------------------------------------ API

    /**
     * Punto di ingresso chiamato da MainActivity. Copia subito gli audio in
     * cache privata su un thread dedicato; a copia finita emette l'evento
     * 'sharedAudio' se il plugin e' gia' vivo (a freddo JS recupera tutto
     * con getPendingSharedAudio()).
     */
    public static void handleShareIntent(Context context, Intent intent, boolean fromNewIntent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        if (HANDLED_INTENTS.put(intent, Boolean.TRUE) != null) return; // gia' consumato
        final Context app = context.getApplicationContext();
        appContext = app;
        final List<Uri> uris = extractUris(intent);
        final String intentType = intent.getType();
        final int flags = intent.getFlags();
        if (uris.isEmpty()) {
            recordErrors(Collections.singletonList(
                "Condivisione senza file audio: l'altra app non ha allegato niente da importare."));
            notifySharedAudio();
            return;
        }
        // A freddo Android puo' riconsegnare lo stesso intent dopo la morte
        // del processo: se e' identico a quello appena consumato, i file
        // sono gia' in cache (o gia' importati e cancellati da JS).
        String fingerprint = fingerprint(action, intentType, uris);
        if (!fromNewIntent && isRecentDuplicate(app, fingerprint)) return;
        EXECUTOR.submit(() -> { int imported = importUris(app, uris, intentType, flags); if (imported > 0) rememberFingerprint(app, fingerprint); });
    }

    @Override
    public void load() {
        instance = this;
        try {
            Context context = getContext();
            if (context != null) {
                appContext = context.getApplicationContext();
                EXECUTOR.submit(() -> ensureScanned(appContext));
            }
        } catch (Exception ignored) {
            // getPendingSharedAudio() rifara' la scansione quando serve.
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (instance == this) instance = null;
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getPendingSharedAudio(PluginCall call) {
        // In coda dietro un'eventuale copia in corso: a freddo JS riceve
        // subito la lista completa invece di una lista vuota provvisoria.
        EXECUTOR.submit(() -> {
            try {
                ensureScanned(contextOrNull());
                call.resolve(pendingPayload());
            } catch (Exception e) {
                call.reject("Audio condivisi non leggibili: " + safeMessage(e), e);
            }
        });
    }

    @PluginMethod
    public void readSharedAudioChunk(PluginCall call) {
        String id = call.getString("id", "");
        long offset = call.getData().optLong("offset", 0L);
        Integer lengthBoxed = call.getInt("length", MAX_CHUNK_BYTES);
        int length = lengthBoxed == null ? MAX_CHUNK_BYTES : lengthBoxed;
        if (!isValidId(id)) {
            call.reject("Identificativo audio condiviso non valido");
            return;
        }
        if (offset < 0) {
            call.reject("Offset di lettura non valido");
            return;
        }
        if (length <= 0) {
            call.reject("Lunghezza chunk non valida");
            return;
        }
        int wanted = Math.min(length, MAX_CHUNK_BYTES);
        EXECUTOR.submit(() -> {
            try {
                ensureScanned(contextOrNull());
                SharedEntry entry = PENDING.get(id);
                if (entry == null || !entry.file.isFile()) {
                    call.reject("Audio condiviso non piu' disponibile: condividilo di nuovo dall'altra app");
                    return;
                }
                long size = entry.file.length();
                if (offset > size) {
                    call.reject("Lettura oltre la fine dell'audio condiviso");
                    return;
                }
                int toRead = (int) Math.min(wanted, Math.max(0L, size - offset));
                byte[] buffer = new byte[toRead];
                int read = 0;
                if (toRead > 0) {
                    try (RandomAccessFile raf = new RandomAccessFile(entry.file, "r")) {
                        raf.seek(offset);
                        while (read < toRead) {
                            int n = raf.read(buffer, read, toRead - read);
                            if (n < 0) break;
                            read += n;
                        }
                    }
                }
                byte[] exact = read == buffer.length ? buffer : java.util.Arrays.copyOf(buffer, read);
                JSObject result = new JSObject();
                result.put("base64", Base64.encodeToString(exact, Base64.NO_WRAP));
                result.put("bytesRead", read);
                result.put("eof", offset + read >= size);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Lettura audio condiviso non riuscita: " + safeMessage(e), e);
            }
        });
    }

    @PluginMethod
    public void clearSharedAudio(PluginCall call) {
        String id = call.getString("id", null);
        if (id != null && !isValidId(id)) {
            call.reject("Identificativo audio condiviso non valido");
            return;
        }
        EXECUTOR.submit(() -> {
            try {
                ensureScanned(contextOrNull());
                int cleared = 0;
                if (id == null) {
                    List<SharedEntry> all;
                    synchronized (PENDING) {
                        all = new ArrayList<>(PENDING.values());
                        PENDING.clear();
                    }
                    for (SharedEntry entry : all) {
                        deleteEntryFiles(entry);
                        cleared++;
                    }
                    LAST_ERRORS.clear();
                } else {
                    SharedEntry entry = PENDING.remove(id);
                    if (entry != null) {
                        deleteEntryFiles(entry);
                        cleared = 1;
                    }
                }
                JSObject result = new JSObject();
                result.put("cleared", cleared);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Pulizia audio condivisi non riuscita: " + safeMessage(e), e);
            }
        });
    }

    // ------------------------------------------------------------- import

    private static int importUris(Context app, List<Uri> uris, String intentType, int flags) {
        int imported = 0;
        List<String> errors = new ArrayList<>();
        try {
            ensureScanned(app);
            if (uris.size() > MAX_FILES) {
                errors.add("Troppi file condivisi: importo i primi " + MAX_FILES
                    + " di " + uris.size() + ", gli altri restano nell'altra app.");
            }
            int count = Math.min(uris.size(), MAX_FILES);
            for (int i = 0; i < count; i++) {
                try {
                    long pendingBytes = 0; synchronized (PENDING) { for (SharedEntry e: PENDING.values()) pendingBytes += e.size; }
                    if (pendingBytes >= MAX_TOTAL_PENDING_BYTES) { errors.add("Troppo audio condiviso in attesa: importa o ignora i file precedenti prima di aggiungerne altri."); break; }
                    SharedEntry entry = copyOne(app, uris.get(i), intentType, flags);
                    PENDING.put(entry.id, entry); imported++;
                } catch (ShareException e) {
                    errors.add(e.getMessage());
                } catch (Exception e) {
                    errors.add("Un file condiviso non e' stato importato: " + safeMessage(e));
                }
            }
        } catch (Exception e) {
            errors.add("Importazione audio condivisi non riuscita: " + safeMessage(e));
        }
        recordErrors(errors);
        notifySharedAudio();
        return imported;
    }

    private static SharedEntry copyOne(Context app, Uri uri, String intentType, int flags)
            throws Exception {
        if (uri == null || !"content".equals(uri.getScheme())) {
            throw new ShareException(
                "File condiviso non supportato: serve un allegato audio da WhatsApp, Telegram o File.");
        }
        ContentResolver resolver = app.getContentResolver();
        boolean persistableTaken = false;
        if ((flags & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0
                && (flags & Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0) {
            try {
                resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                persistableTaken = true;
            } catch (SecurityException ignored) {
                // Grant solo temporaneo: la copia immediata qui sotto basta.
            }
        }
        try {
            String displayName = null;
            long declaredSize = -1L;
            try (Cursor cursor = resolver.query(uri,
                    new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE },
                    null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) displayName = cursor.getString(nameIdx);
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) declaredSize = cursor.getLong(sizeIdx);
                }
            } catch (SecurityException e) {
                throw new ShareException(
                    "Permesso negato per un file condiviso: riprova a condividerlo dall'altra app.");
            }
            String name = sanitizeName(displayName);
            String mime = resolveAudioMime(resolver.getType(uri), intentType, name);
            if (mime == null) {
                throw new ShareException("«" + displayLabel(name)
                    + "» non sembra un file audio supportato: non l'ho importato.");
            }
            if (name == null) name = "audio-condiviso" + extensionForMime(mime);
            long pendingBytes = 0; synchronized (PENDING) { for (SharedEntry e: PENDING.values()) pendingBytes += e.size; }
            if (declaredSize > 0 && pendingBytes + declaredSize > MAX_TOTAL_PENDING_BYTES) throw new ShareException("Troppo audio condiviso in attesa: importa o ignora i precedenti.");
            if (declaredSize > MAX_FILE_BYTES) {
                throw new ShareException("«" + displayLabel(name) + "» supera il limite di 250 MB"
                    + " per file condiviso: non l'ho importato.");
            }
            File dir = shareDir(app);
            String id = UUID.randomUUID().toString();
            File target = new File(dir, id + ".audio");
            long copied = 0L;
            try (InputStream in = resolver.openInputStream(uri)) {
                if (in == null) {
                    throw new ShareException("«" + displayLabel(name)
                        + "» non e' leggibile: riprova a condividerlo dall'altra app.");
                }
                try (OutputStream out = new FileOutputStream(target)) {
                    byte[] buffer = new byte[128 * 1024];
                    int read;
                    while ((read = in.read(buffer)) > 0) {
                        copied += read;
                        if (copied > MAX_FILE_BYTES) {
                            out.close();
                            target.delete();
                            throw new ShareException("«" + displayLabel(name)
                                + "» supera il limite di 250 MB per file condiviso:"
                                + " non l'ho importato.");
                        }
                        out.write(buffer, 0, read);
                    }
                }
            } catch (SecurityException e) {
                target.delete();
                throw new ShareException("Permesso negato per «" + displayLabel(name)
                    + "»: riprova a condividerlo dall'altra app.");
            } catch (ShareException e) {
                throw e;
            } catch (Exception e) {
                target.delete();
                throw new ShareException("Copia di «" + displayLabel(name)
                    + "» non riuscita: " + safeMessage(e));
            }
            if (copied == 0L) {
                target.delete();
                throw new ShareException("«" + displayLabel(name) + "» e' vuoto: non l'ho importato.");
            }
            SharedEntry entry = new SharedEntry(id, name, mime, copied, target);
            writeMeta(entry);
            return entry;
        } finally {
            if (persistableTaken) {
                try {
                    resolver.releasePersistableUriPermission(
                        uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (SecurityException ignored) {
                    // Gia' rilasciato dal sistema: la copia in cache resta valida.
                }
            }
        }
    }

    private static List<Uri> extractUris(Intent intent) {
        LinkedHashSet<Uri> uris = new LinkedHashSet<>();
        try {
            if (intent.getExtras() != null) {
                Object extra = intent.getExtras().get(Intent.EXTRA_STREAM);
                if (extra instanceof Uri) {
                    uris.add((Uri) extra);
                } else if (extra instanceof List) {
                    for (Object item : (List<?>) extra) {
                        if (item instanceof Uri) uris.add((Uri) item);
                    }
                }
            }
        } catch (Exception ignored) {
            // Extra illeggibile: si prova con ClipData qui sotto.
        }
        if (uris.isEmpty()) {
            ClipData clip = intent.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri uri = clip.getItemAt(i).getUri();
                    if (uri != null) uris.add(uri);
                }
            }
        }
        return new ArrayList<>(uris);
    }

    /**
     * Accetta audio/* dal ContentResolver (o dal tipo dell'intent) e, per le
     * app che dichiarano application/octet-stream o niente, un'estensione
     * audio nota nel nome. Restituisce null se non e' audio.
     */
    private static String resolveAudioMime(String resolverMime, String intentType, String name) {
        String mime = normalizeMime(resolverMime);
        if (mime != null && mime.startsWith("audio/")) return mime;
        String fromIntent = normalizeMime(intentType);
        if (fromIntent != null && fromIntent.startsWith("audio/") && !fromIntent.endsWith("/*")) {
            return fromIntent;
        }
        boolean generic = mime == null
            || "application/octet-stream".equals(mime)
            || "application/ogg".equals(mime)
            || "*/*".equals(mime);
        if (generic && name != null) {
            String ext = extensionOf(name);
            String byExt = ext == null ? null : AUDIO_EXT_TO_MIME.get(ext);
            if (byExt != null) return byExt;
            if ("application/ogg".equals(mime)) return "audio/ogg";
        }
        if (fromIntent != null && fromIntent.startsWith("audio/")) {
            // Tipo intent audio/* ma resolver generico e nome senza
            // estensione nota: fidati dell'intent, il decoder JS verifichera'.
            return "audio/*".equals(fromIntent) ? "audio/mpeg" : fromIntent;
        }
        return null;
    }

    private static String normalizeMime(String mime) {
        if (mime == null) return null;
        String clean = mime.trim().toLowerCase(Locale.US);
        int semi = clean.indexOf(';');
        if (semi >= 0) clean = clean.substring(0, semi).trim();
        return clean.isEmpty() ? null : clean;
    }

    private static String extensionOf(String name) {
        int dot = name.lastIndexOf('.');
        if (dot <= 0 || dot == name.length() - 1) return null;
        return name.substring(dot + 1).toLowerCase(Locale.US);
    }

    private static String extensionForMime(String mime) {
        for (Map.Entry<String, String> e : AUDIO_EXT_TO_MIME.entrySet()) {
            if (e.getValue().equals(mime)) return "." + e.getKey();
        }
        return ".mp3";
    }

    /** Nome solo per la UI: niente separatori di percorso o caratteri strani. */
    private static String sanitizeName(String displayName) {
        if (displayName == null) return null;
        String name = displayName.replace('\\', '/');
        int slash = name.lastIndexOf('/');
        if (slash >= 0) name = name.substring(slash + 1);
        StringBuilder clean = new StringBuilder();
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            if (c < 0x20 || c == 0x7f) continue;
            clean.append(c);
        }
        name = clean.toString().trim();
        while (name.startsWith(".")) name = name.substring(1).trim();
        if (name.isEmpty() || ".".equals(name) || "..".equals(name)) return null;
        if (name.length() > 180) {
            String ext = extensionOf(name);
            String suffix = ext == null ? "" : "." + ext;
            name = name.substring(0, 180 - suffix.length()).trim() + suffix;
        }
        return name;
    }

    private static String displayLabel(String name) {
        return name == null ? "file condiviso" : name;
    }

    // ------------------------------------------------------------ storage

    private Context contextOrNull() {
        Context context = appContext;
        if (context != null) return context;
        try {
            Context own = getContext();
            if (own != null) appContext = own.getApplicationContext();
            return appContext;
        } catch (Exception e) {
            return null;
        }
    }

    private static File shareDir(Context app) throws Exception {
        File dir = new File(app.getCacheDir(), SHARE_DIR);
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) {
            throw new Exception("cache privata non disponibile");
        }
        return dir;
    }

    /** Ricostruisce la lista pending dalla cache (processo riavviato). */
    private static synchronized void ensureScanned(Context app) {
        if (scannedCache || app == null) return;
        try {
            File dir = shareDir(app);
            File[] metas = dir.listFiles((d, name) -> name.endsWith(".json"));
            File[] audios = dir.listFiles((d, name) -> name.endsWith(".audio"));
            if (audios != null) for (File audio: audios) { String id=audio.getName().substring(0,audio.getName().length()-6); if(!new File(dir,id+".json").isFile() && System.currentTimeMillis()-audio.lastModified()>PENDING_TTL_MS) audio.delete(); }
            if (metas == null) { scannedCache = true; return; }
            long now = System.currentTimeMillis();
            for (File meta : metas) {
                String id = meta.getName().substring(0, meta.getName().length() - 5);
                File audio = new File(dir, id + ".audio");
                try {
                    if (!isValidId(id) || !audio.isFile() || audio.length() == 0L
                            || now - meta.lastModified() > PENDING_TTL_MS
                            || !isInsideDir(dir, audio)) {
                        meta.delete();
                        audio.delete();
                        continue;
                    }
                    String json = new String(readAll(meta), StandardCharsets.UTF_8);
                    JSONObject object = new JSONObject(json);
                    String name = sanitizeName(object.optString("name", null));
                    String mime = normalizeMime(object.optString("mime", null));
                    if (name == null) name = "audio-condiviso" + extensionForMime(
                        mime == null ? "audio/mpeg" : mime);
                    if (mime == null || !mime.startsWith("audio/")) mime = "audio/mpeg";
                    synchronized (PENDING) {
                        if (!PENDING.containsKey(id)) {
                            PENDING.put(id, new SharedEntry(id, name, mime, audio.length(), audio));
                        }
                    }
                } catch (Exception e) {
                    meta.delete();
                    audio.delete();
                }
            }
            scannedCache = true;
        } catch (Exception ignored) {
            // Cache non leggibile: pending resta quella in memoria e si riprova.
        }
    }

    private static byte[] readAll(File file) throws Exception {
        try (InputStream in = new FileInputStream(file)) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            return out.toByteArray();
        }
    }

    private static void writeMeta(SharedEntry entry) {
        try {
            JSONObject object = new JSONObject();
            object.put("name", entry.name);
            object.put("mime", entry.mime);
            object.put("size", entry.size);
            File meta = metaFile(entry);
            try (OutputStream out = new FileOutputStream(meta)) {
                out.write(object.toString().getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
            // Senza metadati il file resta importabile in questa sessione;
            // solo la ricostruzione dopo riavvio processo lo perderebbe.
        }
    }

    private static File metaFile(SharedEntry entry) {
        return new File(entry.file.getParentFile(), entry.id + ".json");
    }

    private static void deleteEntryFiles(SharedEntry entry) {
        try {
            File dir = entry.file.getParentFile();
            if (dir != null && isInsideDir(dir, entry.file)) entry.file.delete();
            File meta = metaFile(entry);
            if (dir != null && isInsideDir(dir, meta)) meta.delete();
        } catch (Exception ignored) {
            // La cache privata viene comunque ripulita dal sistema.
        }
    }

    private static boolean isInsideDir(File dir, File file) {
        try {
            String dirPath = dir.getCanonicalPath() + File.separator;
            return file.getCanonicalPath().startsWith(dirPath);
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isValidId(String id) {
        return id != null && id.matches("[A-Za-z0-9_-]{8,64}");
    }

    // ------------------------------------------------------------- eventi

    private static void recordErrors(List<String> errors) {
        if (errors.isEmpty()) return;
        synchronized (LAST_ERRORS) {
            LAST_ERRORS.clear();
            for (String error : errors) {
                if (LAST_ERRORS.size() >= MAX_FILES) break;
                LAST_ERRORS.add(error);
            }
        }
    }

    private static JSObject pendingPayload() throws Exception {
        JSONArray files = new JSONArray();
        synchronized (PENDING) {
            for (SharedEntry entry : PENDING.values()) {
                JSObject file = new JSObject();
                file.put("id", entry.id);
                file.put("name", entry.name);
                file.put("mime", entry.mime);
                file.put("size", entry.file.isFile() ? entry.file.length() : entry.size);
                files.put(file);
            }
        }
        JSONArray errors = new JSONArray();
        synchronized (LAST_ERRORS) {
            for (String error : LAST_ERRORS) errors.put(error);
        }
        JSObject payload = new JSObject();
        payload.put("files", files);
        payload.put("errors", errors);
        return payload;
    }

    private static void notifySharedAudio() {
        SediciSharePlugin plugin = instance;
        if (plugin == null) return; // a freddo: JS usa getPendingSharedAudio()
        try {
            // retain=false: niente doppia consegna con getPendingSharedAudio().
            plugin.notifyListeners("sharedAudio", pendingPayload(), false);
        } catch (Exception ignored) {
            // Listener JS non ancora pronto: la lista pending resta in cache.
        }
    }

    // ------------------------------------------------------- deduplicazione

    /** Hash degli URI: mai salvati o loggati in chiaro. */
    private static String fingerprint(String action, String type, List<Uri> uris) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update((action + "|" + (type == null ? "" : type)).getBytes(StandardCharsets.UTF_8));
            for (Uri uri : uris) {
                digest.update((byte) 0);
                digest.update(uri.toString().getBytes(StandardCharsets.UTF_8));
            }
            StringBuilder hex = new StringBuilder();
            for (byte b : digest.digest()) hex.append(String.format(Locale.US, "%02x", b));
            return hex.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private static boolean isRecentDuplicate(Context app, String fingerprint) {
        if (fingerprint.isEmpty()) return false;
        SharedPreferences prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long at = prefs.getLong("lastShareAt", 0L);
        return fingerprint.equals(prefs.getString("lastShareFingerprint", ""))
            && System.currentTimeMillis() - at < COLD_REDELIVERY_WINDOW_MS;
    }

    private static void rememberFingerprint(Context app, String fingerprint) {
        if (fingerprint.isEmpty()) return;
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("lastShareFingerprint", fingerprint)
            .putLong("lastShareAt", System.currentTimeMillis())
            .apply();
    }

    private static String safeMessage(Exception e) {
        String message = e.getMessage();
        return message == null || message.trim().isEmpty()
            ? e.getClass().getSimpleName() : message.trim();
    }

    private static final class ShareException extends Exception {
        ShareException(String message) {
            super(message);
        }
    }
}
