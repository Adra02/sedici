package app.zeno.ui
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import app.zeno.BeatPlayer
import app.zeno.data.UpdateInfo
import app.zeno.data.ZenoData
import app.zeno.data.ZenoProject
import kotlinx.coroutines.delay

/**
 * ZENO: lista progetti tipo Notes, poi il progetto aperto con blocco
 * note + rimario + beat suo. Indietro dal progetto torna alla lista;
 * un progetto nuovo rimasto vuoto (niente testo, niente beat) si butta.
 */
@Composable fun ZenoApp(beat:BeatPlayer,data:ZenoData,modifier:Modifier=Modifier){
 ZenoTheme{
  var update by remember{mutableStateOf<UpdateInfo?>(null)}
  LaunchedEffect(Unit){while(true){data.updates.checkForUpdate{if(it!=null)update=it};delay(11*60*1000L)}}
  val launcher=rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()){uri->if(uri!=null)beat.import(uri)}
  var openId by remember{mutableStateOf<String?>(null)}
  var projects by remember{mutableStateOf<List<ZenoProject>>(emptyList())}
  fun refresh(){projects=data.projects.listProjects()}
  LaunchedEffect(Unit){refresh()}
  fun closeProject(){
   val id=openId?:return
   data.projects.flush()
   beat.closeProject()
   if(data.projects.isEmptyProject(id))data.projects.deleteProject(id)
   openId=null;refresh()
  }
  fun openProject(id:String){
   beat.switchProject(id)
   openId=id
  }
  BackHandler(enabled=openId!=null){closeProject()}
  Box(modifier.fillMaxSize().background(ZenoColors.Background)){
   val id=openId
   if(id==null){
    ProjectsScreen(projects,update,
     onOpen={openProject(it)},
     onNew={openProject(data.projects.createProject())},
     onDelete={data.projects.deleteProject(it);refresh()},
     onInstallUpdate={data.updates.downloadAndInstall(it)},
     onDismissUpdate={update?.let{data.updates.snooze(it.versionName)};update=null})
   }else{
    key(id){
     NotesScreen(data.projects.notesFor(id),data.rhymes,beat,update,
      {launcher.launch(arrayOf("audio/*"))},
      {data.updates.downloadAndInstall(it)},
      {update?.let{data.updates.snooze(it.versionName)};update=null},
      onBack={closeProject()})
    }
   }
  }
 }
}
