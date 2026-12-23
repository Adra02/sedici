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
  setContent{ZenoApp(beat,data)}
 }
 override fun onDestroy(){if(isFinishing){retainedBeat?.release();retainedBeat=null;retainedData=null};super.onDestroy()}
 private companion object{var retainedBeat:BeatPlayer?=null;var retainedData:ZenoData?=null}
}
