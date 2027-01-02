package app.zeno.ui
import android.content.Context
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.zeno.BeatPlayer
import app.zeno.data.StudioShare
import app.zeno.data.UpdateInfo
import app.zeno.data.ZenoData
import zeno.cloud.SupabaseAuth
import zeno.cloud.SupabaseProjectSync
import zeno.cloud.SyncIdentityStore
import zeno.cloud.AccountSyncDialog
import zeno.cloud.GoogleAccountGate
import zeno.cloud.SyncMessageLine
import zeno.cloud.SyncMessageLines
import zeno.cloud.syncErrorLine
import app.zeno.cloud.StartProjectSyncPort
import app.zeno.cloud.StartSyncWorker
import zeno.cloud.SyncScheduling
import app.zeno.data.FileProjectsRepository
import app.zeno.data.ZenoProject
import app.zeno.data.cleanLocalText
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable fun ZenoApp(
 beat:BeatPlayer,data:ZenoData,modifier:Modifier=Modifier,
 pickForStudio:Boolean=false,onPicked:()->Unit={},
 accountAuth:SupabaseAuth,
 authRevision:Int=0,
){
 ZenoTheme{
  val context=LocalContext.current.applicationContext
  val cloudSync=remember{SupabaseProjectSync(context,accountAuth,StartProjectSyncPort(context,data.projects as FileProjectsRepository),"start")}
  GoogleAccountGate(accountAuth,cloudSync,"Zeno Start",authRevision,
   onSyncWarnings={SyncScheduling.now(context,StartSyncWorker::class.java,"zeno-start-sync-now",120)}
  ){_,onLoggedOut,syncLines->
   ZenoAuthenticatedApp(beat,data,modifier,pickForStudio,onPicked,accountAuth,authRevision,cloudSync,syncLines){
    beat.pause();onLoggedOut()
   }
  }
 }
}

@Composable private fun ZenoAuthenticatedApp(
 beat:BeatPlayer,data:ZenoData,modifier:Modifier=Modifier,
 pickForStudio:Boolean=false,onPicked:()->Unit={},
 accountAuth:SupabaseAuth,
 authRevision:Int=0,
 cloudSync:SupabaseProjectSync,
 initialSyncLines:List<SyncMessageLine>,
 onLoggedOut:()->Unit,
){
  val context=LocalContext.current.applicationContext
  val scope=rememberCoroutineScope()
  var showAccount by remember{mutableStateOf(false)}
  var update by remember{mutableStateOf<UpdateInfo?>(null)}
  var updateMessage by remember{mutableStateOf("")}
  var updateChecking by remember{mutableStateOf(false)}
  var pickMessage by remember{mutableStateOf("")}
  var syncLines by remember{mutableStateOf(initialSyncLines)}
  var syncExpanded by remember{mutableStateOf(false)}
  var picking by remember{mutableStateOf(false)}
  LaunchedEffect(initialSyncLines){syncLines=initialSyncLines}
  // Invio a Zeno REC in preparazione: se si esce dal picker (indietro)
  // prima che finisca, Zeno REC non deve aprirsi da solo dopo.
  val pickCancel=remember{object{var value:(() -> Unit)?=null}}
  DisposableEffect(Unit){onDispose{pickCancel.value?.invoke()}}
  // Nel picker niente controllo aggiornamenti: solo scegliere il progetto.
  LaunchedEffect(pickForStudio){
   if(pickForStudio)return@LaunchedEffect
   while(true){data.updates.checkForUpdate{if(it!=null)update=it};delay(11*60*1000L)}
  }
  fun checkUpdatesManually(){
   if(updateChecking)return
   updateChecking=true;updateMessage="Controllo gli aggiornamenti…"
   data.updates.checkForUpdateManually{found,message->
    update=found;updateMessage=message.orEmpty();updateChecking=false
   }
  }
  fun installUpdate(info:UpdateInfo){
   updateMessage="Scarico aggiornamento… 0%"
   data.updates.downloadAndInstall(info,{percent->updateMessage="Scarico aggiornamento… $percent%"},{error->updateMessage=error})
  }
  // Doppio tocco: un solo nuovo progetto / un solo selettore beat.
  val newGuard=remember{object{var value=false}}
  val importGuard=remember{object{var value=false}}
  val launcher=rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()){uri->importGuard.value=false;if(uri!=null)beat.import(uri)}
  var openId by remember{mutableStateOf<String?>(null)}
  var closingProject by remember{mutableStateOf(false)}
  var projects by remember{mutableStateOf<List<ZenoProject>>(emptyList())}
  var deletedProjects by remember{mutableStateOf<List<ZenoProject>>(emptyList())}
  var projectsLoaded by remember{mutableStateOf(false)}
  var deleteMessage by remember{mutableStateOf("")}
  fun refresh(){scope.launch{val lists=withContext(Dispatchers.IO){data.projects.listProjects() to data.projects.deletedProjects()};projects=lists.first;deletedProjects=lists.second;projectsLoaded=true}}
  LaunchedEffect(authRevision){refresh()}
  // Sync triggers: before this, edits after the login gate uploaded only
  // via Account dialog, app restart, or a background worker that skipped
  // itself as "success" while the app was open.
  var syncRunning by remember{mutableStateOf(false)}
  var lastHomeSyncAt by remember{mutableStateOf(System.currentTimeMillis())}
  fun queueSync(delaySeconds:Long=5){
   SyncScheduling.now(context,StartSyncWorker::class.java,"zeno-start-sync-now",delaySeconds)
  }
  fun syncHomeNow(){
   if(syncRunning||openId!=null||pickForStudio)return
   if(accountAuth.currentSession()==null)return
   syncRunning=true;lastHomeSyncAt=System.currentTimeMillis()
   scope.launch{
    // Show the outcome (green/amber/red lines) instead of discarding it,
    // and queue an automatic background retry on a partial sync.
    runCatching{withContext(Dispatchers.IO){cloudSync.syncNow()}}
     .onSuccess{syncLines=it.lines;if(it.warnings>0)queueSync(120)}
     .onFailure{syncLines=syncErrorLine(it);queueSync(120)}
    syncRunning=false;refresh()
   }
  }
  val lifecycleOwner=androidx.compose.ui.platform.LocalLifecycleOwner.current
  DisposableEffect(lifecycleOwner){
   val observer=androidx.lifecycle.LifecycleEventObserver{_,event->
    if(event==androidx.lifecycle.Lifecycle.Event.ON_RESUME&&
     System.currentTimeMillis()-lastHomeSyncAt>30_000)syncHomeNow()
   }
   lifecycleOwner.lifecycle.addObserver(observer)
   onDispose{lifecycleOwner.lifecycle.removeObserver(observer)}
  }
  LaunchedEffect(openId){if(openId==null)newGuard.value=false}
  fun closeProject(){
   val id=openId?:return
   beat.closeProject()
   closingProject=true
   openId=null
   scope.launch{
    withContext(Dispatchers.IO){
     data.projects.flush()
     // Only delete a never-synced empty note. A synced project that looks
     // empty here must not become a cloud tombstone.
     val synced=runCatching{
      val user=accountAuth.currentSession()?.userId
      user!=null&&SyncIdentityStore(context).findSyncId(user,id)!=null
     }.getOrDefault(false)
     if(!synced&&data.projects.isEmptyProject(id))data.projects.deleteProject(id)
    }
    closingProject=false;refresh();syncHomeNow()
   }
  }
  fun openProject(id:String){beat.switchProject(id);openId=id}
  // Picker lanciato da Zeno REC su Zeno Start gia' aperta (singleTop): chiudi il
  // progetto aperto (flush vero) e mostra la lista aggiornata, altrimenti
  // il picker non comparirebbe. Uscendo dal picker, annulla un invio in
  // preparazione: Zeno REC non deve aprirsi dopo.
  LaunchedEffect(pickForStudio){
   if(pickForStudio){if(openId!=null)closeProject() else refresh()}
   else{pickCancel.value?.invoke();pickCancel.value=null;picking=false;pickMessage="";refresh()}
  }
  fun pickProject(id:String){
   if(picking)return
   // La scheda scelta mostrava un testo (titolo vero o anteprima)?
   // Allora il testo DEVE partire: se il caricamento lo trova vuoto,
   // StudioShare blocca con errore invece di mandare il solo beat.
   // Testo sempre obbligatorio: senza testo niente invio col solo beat.
   picking=true;pickMessage="Preparo testo e beat…"
   scope.launch{
    val loaded=runCatching{withContext(Dispatchers.IO){
     // Prima il testo piu' recente (anche se ancora in attesa di
     // scrittura in un'altra istanza aperta), poi flush su disco:
     // cosi' si manda l'ultimo testo anche se la scrittura fallisse.
     val text=data.projects.notesFor(id).loadNote()
     data.projects.flush()
     val prefs=context.getSharedPreferences("zeno-beat-$id",Context.MODE_PRIVATE)
     val file=cleanLocalText(prefs.getString("localPath",null)).takeIf{it.isNotBlank()}?.let{File(it)}?.takeIf{it.isFile&&it.length()>0}
     val uri=cleanLocalText(prefs.getString("uri",null)).takeIf{it.isNotBlank()}?.let{runCatching{Uri.parse(it)}.getOrNull()}
     Triple(text,file to uri,cleanLocalText(prefs.getString("name","")))
    }}.getOrElse{picking=false;pickMessage="Non riesco a leggere questo progetto. Riprova.";return@launch}
    val currentAccount = runCatching {
     SupabaseAuth(context,"app.sedici.rap://auth-callback").currentSession()
    }.getOrNull()
    // Upload first, then share the sync id: REC must never hold a binding
    // to a cloud project that does not exist yet (deleting it in REC would
    // tombstone the Start original on its first sync).
    val pickSync = if(currentAccount!=null) runCatching{
     withContext(Dispatchers.IO){cloudSync.syncNow()}
    } else null
    if(pickSync?.getOrNull()?.warnings?.let{it>0}==true)queueSync(120)
    val cloudSyncId = if(currentAccount != null) runCatching {
     SyncIdentityStore(context).getOrCreate(currentAccount.userId,id)
    }.getOrElse {
     picking=false
     pickMessage=it.message ?: "Questo progetto non può essere collegato all'account corrente."
     return@launch
    } else null
    if (pickSync?.isFailure == true) {
     queueSync(120)
     pickMessage="Cloud non raggiungibile: apro la copia locale e riproverò la sincronizzazione."
    }
    pickCancel.value=StudioShare.openInStudio(context,loaded.first,loaded.second.first,loaded.second.second,loaded.third,
     onError={err->picking=false;pickMessage=err},
     onSuccess={
      // Pausa solo quando Studio si apre davvero: se manca o il beat
      // e' illeggibile, il beat di Zeno Start non si ferma per niente.
      if(beat.playing||beat.wantPlay)beat.pause()
      onPicked()
     },requireText=true,syncId=cloudSyncId,syncUserId=currentAccount?.userId)
   }
  }
  BackHandler(enabled=openId!=null){closeProject()}
  Box(modifier.fillMaxSize().background(ZenoColors.Background)){
   val id=openId
   if(id==null){
    Column(Modifier.fillMaxSize()){
     if(!pickForStudio){
      Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal=12.dp,vertical=2.dp),horizontalArrangement=Arrangement.End){
       TextButton(enabled=!updateChecking,onClick={checkUpdatesManually()}){
        Text(if(updateChecking)"Controllo…" else "Controlla aggiornamenti",color=ZenoColors.TextSecondary)
       }
       TextButton(onClick={showAccount=true}){
        Text(if(accountAuth.currentSession()==null)"Account · Sync" else "Account · connesso",color=ZenoColors.TextPrimary)
       }
      }
      if(showAccount) AccountSyncDialog(accountAuth,cloudSync,onDismiss={showAccount=false;refresh()},refreshKey=authRevision,onLoggedOut={showAccount=false;openId=null;projects=emptyList();projectsLoaded=false;onLoggedOut()},onSyncWarnings={queueSync(120)})
      if(syncLines.isNotEmpty()){
       Row(Modifier.fillMaxWidth().padding(horizontal=16.dp,vertical=4.dp),verticalAlignment=androidx.compose.ui.Alignment.CenterVertically){
        Text(syncLines.first().text,color=when(syncLines.first().severity){
         zeno.cloud.SyncSeverity.SUCCESS->ZenoColors.Success
         zeno.cloud.SyncSeverity.WARNING->androidx.compose.ui.graphics.Color(0xFFFBBF24)
         zeno.cloud.SyncSeverity.ERROR->androidx.compose.ui.graphics.Color(0xFFFF6B6B)
         zeno.cloud.SyncSeverity.INFO->ZenoColors.TextSecondary
        },maxLines=2,overflow=androidx.compose.ui.text.style.TextOverflow.Ellipsis,modifier=Modifier.weight(1f),fontSize=12.sp)
        if(syncLines.size>1) TextButton(onClick={syncExpanded=!syncExpanded}){
         Text(if(syncExpanded)"Nascondi" else "Dettagli",fontSize=12.sp)
        }
       }
       if(syncExpanded&&syncLines.size>1){
        Column(Modifier.fillMaxWidth().heightIn(max=128.dp).verticalScroll(rememberScrollState()).padding(horizontal=16.dp)){
         SyncMessageLines(syncLines.drop(1))
        }
       }
      }
      if(deleteMessage.isNotBlank()) Text(deleteMessage,color=androidx.compose.ui.graphics.Color(0xFFFF6B6B),fontSize=12.sp,modifier=Modifier.padding(horizontal=16.dp,vertical=2.dp))
     }
     Box(Modifier.weight(1f)){
      ProjectsScreen(projects,update,
       onOpen={if(!closingProject){if(pickForStudio)pickProject(it)else openProject(it)}},
       onNew={if(!newGuard.value){newGuard.value=true;openProject(data.projects.createProject());queueSync(30)}},
       onDelete={
        val projectId=it
        scope.launch{
         val deleted=withContext(Dispatchers.IO){data.projects.deleteProject(projectId)}
         if(deleted){deleteMessage="";refresh();syncHomeNow()}
         else deleteMessage="Non ho eliminato il progetto: la copia di sicurezza non è verificata."
        }
       },
       trashedProjects=deletedProjects,
       onRestore={trashId->
        scope.launch{
         val restored=withContext(Dispatchers.IO){data.projects.restoreDeletedProject(trashId)}
         if(restored!=null){deleteMessage="Copia ripristinata come nuovo progetto.";refresh();queueSync(5)}
         else deleteMessage="Non riesco a ripristinare la copia."
        }
       },
       onInstallUpdate={installUpdate(it)},
       onDismissUpdate={update?.let{data.updates.snooze(it.versionName)};update=null},
       pickForStudio=pickForStudio,loading=!projectsLoaded,updateMessage=updateMessage)
     }
     if(pickForStudio&&pickMessage.isNotBlank()){
      Text(pickMessage,color=if(pickMessage.startsWith("Preparo"))ZenoColors.TextSecondary else androidx.compose.ui.graphics.Color(0xFFFF6B6B),fontSize=14.sp,
       modifier=Modifier.padding(horizontal=16.dp,vertical=10.dp))
     }
    }
   }else{
    key(id){
     NotesScreen(data.projects.notesFor(id),data.rhymes,beat,update,
      {if(!importGuard.value){importGuard.value=true;runCatching{launcher.launch(arrayOf("audio/*"))}.onFailure{importGuard.value=false}}},
      {installUpdate(it)},
      {update?.let{data.updates.snooze(it.versionName)};update=null},
      onBack={closeProject()},updateMessage=updateMessage)
    }
   }
  }
 }
