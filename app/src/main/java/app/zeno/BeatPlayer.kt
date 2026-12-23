package app.zeno
import android.content.Context
import android.content.Intent
import android.media.MediaPlayer
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
class BeatPlayer(private val context:Context){
 private val prefs=context.getSharedPreferences("zeno-beat",Context.MODE_PRIVATE)
 private var player:MediaPlayer?=null
 var name:String by mutableStateOf(prefs.getString("name","")?:""); private set
 var playing by mutableStateOf(false); private set
 var ready by mutableStateOf(false); private set
 var error by mutableStateOf(""); private set
 private val listeners=mutableSetOf<()->Unit>()
 fun addListener(l:()->Unit){listeners+=l}; fun removeListener(l:()->Unit){listeners-=l}
 private fun notifyListeners(){listeners.toList().forEach{runCatching{it()}}}
 init{prefs.getString("uri",null)?.let{prepare(Uri.parse(it),false)}}
 fun import(uri:Uri){
   runCatching{context.contentResolver.takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION)}
   name=queryName(uri); prefs.edit().putString("uri",uri.toString()).putString("name",name).apply()
   prepare(uri,true)
 }
 private fun queryName(uri:Uri):String{context.contentResolver.query(uri,arrayOf(OpenableColumns.DISPLAY_NAME),null,null,null)?.use{if(it.moveToFirst())return it.getString(0)?:"Beat"};return uri.lastPathSegment?:"Beat"}
 private fun prepare(uri:Uri,autoplay:Boolean){
   releasePlayer(); ready=false; playing=false; error=""
   try{player=MediaPlayer().apply{setDataSource(context,uri);setOnPreparedListener{ready=true;if(autoplay)play() else notifyListeners()};setOnCompletionListener{playing=false;notifyListeners()};setOnErrorListener{_,_,_->error="Beat non leggibile";playing=false;ready=false;notifyListeners();true};prepareAsync()}}catch(e:Exception){error="Beat non leggibile"}
   notifyListeners()
 }
 fun toggle(){if(playing)pause() else play()}
 fun play(){val p=player?:return;if(!ready)return;runCatching{p.start();playing=true};notifyListeners()}
 fun pause(){runCatching{player?.pause()};playing=false;notifyListeners()}
 fun restart(){runCatching{player?.seekTo(0)};play()}
 fun change(){pause()}
 private fun releasePlayer(){runCatching{player?.release()};player=null}
 fun release(){releasePlayer();playing=false;ready=false}
}
