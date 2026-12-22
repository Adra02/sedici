# ZENO online — deploy parent (budget zero)

Architettura: app Android → backend Vercel Hobby (PIN, job, upload a blocchi 3,5 MB, progresso, download) → Vercel Blob privato temporaneo → GitHub Actions in repository **privato** separato (separazione MDX professionale stessa qualità + Vosk + produzione/gate ZENO) → output privati → app scarica, notifica “Traccia pronta”, progetto modificabile. Nessun token GitHub/Blob nell'APK. Input remoto cancellato dal worker appena scaricato; output/stato cancellati dal cron entro 24 ore.

## Limiti gratuiti reali (verificati 2026-12-22, ricontrollare al deploy)
- GitHub Free privato: 2.000 minuti Linux/mese, runner standard privato 2 CPU/8 GB, job max 6 ore. Stima separazione professionale demo 3:15: circa 9–15 minuti/job sul runner; circa 130–200 job/mese prima del limite, senza carta i job si fermano invece di addebitare.
- Vercel Hobby: funzioni/orchestrazione, body circa 4,5 MB (per questo upload a blocchi 3,5 MB), uso personale/non commerciale.
- Vercel Blob Hobby: circa 1 GB storage, 10 GB trasferimento/mese, limiti duri senza addebito oltre soglia. Output WAV/stem vanno scaricati e cancellati entro 24 ore.
- Hugging Face Spaces CPU free non scelto: creazione compute Gradio/Docker free non garantita senza piano a pagamento; ZeroGPU quota/queue variabili.
- Coda: un job alla volta (`concurrency: zeno-worker`) per proteggere minuti/privacy; app mostra fase/percentuale/stallo.

## Passi parent
1. Creare repository GitHub **privato** separato, es. `zeno-worker`. Non usare il repo pubblico app per audio.
2. Copiare nel repo privato: `src/`, `package.json`, `package-lock.json`, `tsconfig*.json`, `online/` e spostare `online/.github/workflows/zeno-worker.yml` in `.github/workflows/zeno-worker.yml` del repo privato. Non copiare audio/demo/APK/segreti.
3. Vercel: nuovo progetto dalla cartella `online/`, creare Blob store **privato** e collegarlo (genera `BLOB_READ_WRITE_TOKEN` lato server).
4. Generare PIN personale per Alessandro e secret casuali lunghi. Impostare su Vercel:
   - `ZENO_PIN_HASH` = SHA-256 esadecimale del PIN (mai PIN in chiaro nel repo)
   - `ZENO_WORKER_SECRET` = secret casuale
   - `CRON_SECRET` = secret casuale
   - `GITHUB_OWNER=Adra02`
   - `GITHUB_WORKER_REPO=zeno-worker`
   - `GITHUB_TOKEN` = fine-grained token solo repo privato worker, permesso Actions read/write; solo Vercel, mai APK/chat.
5. Nel repo privato GitHub: secrets `BLOB_READ_WRITE_TOKEN`, `ZENO_WORKER_SECRET` (stesso valore Vercel); variable `ZENO_API_URL=https://<progetto>.vercel.app`.
6. Deploy Vercel. In ZENO → Demo pronta → Online: inserire URL Vercel e PIN una volta. Oppure build APK con `VITE_ZENO_API_URL` (solo URL pubblico, PIN resta inserito da Alessandro).
7. Test reale: demo breve, poi demo “Come”: upload blocchi, coda, blocchi separazione x/44, alignment, layer/render/master, notifica, download final/stem/meta, progetto modificabile, input remoto assente, cleanup 24h.
8. Se minuti Blob/GitHub finiscono: app deve dire limite gratuito raggiunto e offrire fallback locale; non attivare pagamenti/carta senza Alessandro.

## Sicurezza/privacy
- Audio solo Blob privato + runner privato; niente repo pubblico, release pubbliche o log con contenuto.
- PIN verificato lato server con hash; worker callback HMAC; download solo con PIN.
- Job ID UUID; stato/output scadenza 24 ore; cron cleanup giornaliero.
- Modelli scaricati nel runner con SHA-256 verificato: MDX Voc FT e Vosk italiano small.
