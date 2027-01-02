package app.zeno
import android.app.Activity
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.zeno.data.ZenoData
import app.zeno.data.createZenoData
import app.zeno.ui.ZenoApp
import zeno.cloud.SupabaseAuth
import zeno.cloud.SyncScheduling
import app.zeno.cloud.StartSyncWorker
class MainActivity:ComponentActivity(){
 private lateinit var beat:BeatPlayer; private lateinit var data:ZenoData
 // Picker per Zeno REC o lista normale: puo' cambiare se l'intent arriva
 // a un'istanza gia' aperta (singleTop, onNewIntent).
 private var pickForStudio by mutableStateOf(false)
 private lateinit var accountAuth: SupabaseAuth
 private val authRevision = mutableStateOf(0)
 override fun onCreate(savedInstanceState:Bundle?){super.onCreate(savedInstanceState)
  activityCount++
  beat=retainedBeat?:BeatPlayer(applicationContext).also{retainedBeat=it}
  data=retainedData?:createZenoData(applicationContext).also{retainedData=it}
  accountAuth=SupabaseAuth(applicationContext,"app.sedici.rap://auth-callback")
  SyncScheduling.periodic(this,StartSyncWorker::class.java,"zeno-start-sync-periodic")
  handleOAuthCallback(intent)
  val pickerPrefs=getSharedPreferences(PICK_PREFS,MODE_PRIVATE)
  pickForStudio=intent?.action==PICK_ACTION ||
   (intent?.data?.host=="auth-callback"&&pickerPrefs.getBoolean(PICK_KEY,false))
  if(pickForStudio)pickerPrefs.edit().putBoolean(PICK_KEY,true).apply()
  setContent{ZenoApp(beat,data,pickForStudio=pickForStudio,accountAuth=accountAuth,authRevision=authRevision.value,onPicked={
   // Se Zeno REC ha lanciato per risultato, dillo; poi chiudi il picker
   // e si torna a Zeno REC (il progetto viaggia con l'intent di invio).
   setResult(Activity.RESULT_OK);finish()
  })}
 }
 override fun onNewIntent(intent:Intent){super.onNewIntent(intent);setIntent(intent)
  handleOAuthCallback(intent)
  when {
   intent.action==PICK_ACTION->{pickForStudio=true;getSharedPreferences(PICK_PREFS,MODE_PRIVATE).edit().putBoolean(PICK_KEY,true).apply()}
   intent.data?.host=="auth-callback"->{pickForStudio=getSharedPreferences(PICK_PREFS,MODE_PRIVATE).getBoolean(PICK_KEY,pickForStudio)}
   else->{pickForStudio=false;getSharedPreferences(PICK_PREFS,MODE_PRIVATE).edit().remove(PICK_KEY).apply()}
  }
 }
 @Deprecated("Use the system back dispatcher")
 override fun onBackPressed(){
  if(pickForStudio){
   getSharedPreferences(PICK_PREFS,MODE_PRIVATE).edit().remove(PICK_KEY).apply()
   pickForStudio=false
   setResult(Activity.RESULT_CANCELED)
   finish()
  }else super.onBackPressed()
 }
 private fun handleOAuthCallback(intent:Intent?){
  val uri=intent?.data?:return
  if(uri.scheme!="app.sedici.rap"||uri.host!="auth-callback")return
  Thread{
   val result=runCatching{accountAuth.finishOAuth(intent)}
   runOnUiThread{
    authRevision.value++
    result.onSuccess{session->if(session!=null){SyncScheduling.now(this,StartSyncWorker::class.java,"zeno-start-sync-now");android.widget.Toast.makeText(this,"Account Zeno collegato",android.widget.Toast.LENGTH_SHORT).show()}}
     .onFailure{error->android.widget.Toast.makeText(this,"Accesso non riuscito: ${error.message}",android.widget.Toast.LENGTH_LONG).show()}
   }
  }.apply{isDaemon=true;name="zeno-oauth-callback"}.start()
 }
 override fun onPause(){
  // Testo scritto nell'ultimo istante: scrivilo subito, non aspettare il debounce.
  runCatching{data.projects.flush()}
  // E accoda la sync: in background il worker carica testo/beat nuovi.
  runCatching{SyncScheduling.now(this,StartSyncWorker::class.java,"zeno-start-sync-now",5)}
  super.onPause()
 }
 override fun onStop(){
  // Fuori dall'app il beat si ferma: senza notifica di controllo non deve
  // continuare a suonare da solo. Al ritorno riparte con Play.
  if(!isChangingConfigurations) runCatching{beat.pause()}
  super.onStop()
 }
 override fun onDestroy(){
  activityCount--
  // Beat e dati sono condivisi tra istanze (es. Zeno Start gia' aperta sotto
  // il picker lanciato da Zeno REC): liberali solo quando chiude l'ultima,
  // altrimenti il picker che finisce ucciderebbe il beat dell'altra.
  if(isFinishing){
   getSharedPreferences(PICK_PREFS,MODE_PRIVATE).edit().remove(PICK_KEY).apply()
   if(activityCount<=0){retainedBeat?.release();retainedBeat=null;retainedData=null}
  }
  super.onDestroy()
 }
 private companion object{
  const val PICK_ACTION="app.zeno.action.SCEGLI_PROGETTO_PER_STUDIO"
  const val PICK_PREFS="zeno-start-picker"
  const val PICK_KEY="for-studio"
  var retainedBeat:BeatPlayer?=null;var retainedData:ZenoData?=null
  var activityCount=0
 }
}
