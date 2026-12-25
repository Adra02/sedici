package app.zeno
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import app.zeno.data.ZenoData
import app.zeno.data.createZenoData
import app.zeno.ui.ZenoApp
class MainActivity:ComponentActivity(){
 private lateinit var beat:BeatPlayer; private lateinit var data:ZenoData
 override fun onCreate(savedInstanceState:Bundle?){super.onCreate(savedInstanceState)
  beat=retainedBeat?:BeatPlayer(applicationContext).also{retainedBeat=it}
  data=retainedData?:createZenoData(applicationContext).also{retainedData=it}
  setContent{ZenoApp(beat,data,pickForStudio=intent?.action=="app.zeno.action.SCEGLI_PROGETTO_PER_STUDIO",onPicked={finish()})}
 }
 override fun onPause(){
  // Testo scritto nell'ultimo istante: scrivilo subito, non aspettare il debounce.
  runCatching{data.projects.flush()}
  super.onPause()
 }
 override fun onStop(){
  // Fuori dall'app il beat si ferma: senza notifica di controllo non deve
  // continuare a suonare da solo. Al ritorno riparte con Play.
  if(!isChangingConfigurations) runCatching{beat.pause()}
  super.onStop()
 }
 override fun onDestroy(){if(isFinishing){retainedBeat?.release();retainedBeat=null;retainedData=null};super.onDestroy()}
 private companion object{var retainedBeat:BeatPlayer?=null;var retainedData:ZenoData?=null}
}
