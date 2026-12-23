package app.zeno.ui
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
import kotlinx.coroutines.delay
@Composable fun ZenoApp(beat:BeatPlayer,data:ZenoData,modifier:Modifier=Modifier){
 ZenoTheme{
  var tick by remember{mutableIntStateOf(0)}
  DisposableEffect(beat){val l={tick++;Unit};beat.addListener(l);onDispose{beat.removeListener(l);Unit}}
  var update by remember{mutableStateOf<UpdateInfo?>(null)}
  LaunchedEffect(Unit){while(true){data.updates.checkForUpdate{if(it!=null)update=it};delay(11*60*1000L)}}
  val launcher=rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()){uri->if(uri!=null)beat.import(uri)}
  Box(modifier.fillMaxSize().background(ZenoColors.Background)){
   tick.hashCode();NotesScreen(data.notes,data.rhymes,beat,update,{launcher.launch(arrayOf("audio/*"))},{data.updates.downloadAndInstall(it)},{update?.let{data.updates.snooze(it.versionName)};update=null})
  }
 }
}
