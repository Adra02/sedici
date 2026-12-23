package app.zeno
import android.content.Context
import android.content.Intent
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaPlayer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.max

class BeatPlayer(private val context:Context){
 private val prefs=context.getSharedPreferences("zeno-beat",Context.MODE_PRIVATE)
 private val main=Handler(Looper.getMainLooper())
 private var player:MediaPlayer?=null
 private var currentUri:Uri?=null
 var name:String by mutableStateOf(prefs.getString("name","")?:""); private set
 var playing by mutableStateOf(false); private set
 var ready by mutableStateOf(false); private set
 var error by mutableStateOf(""); private set
 var durationMs by mutableIntStateOf(0); private set
 var positionMs by mutableIntStateOf(0); private set
 var startMs by mutableIntStateOf(0); private set
 var loop by mutableStateOf(false); private set
 var peaks by mutableStateOf<List<Float>>(emptyList()); private set
 private val listeners=mutableSetOf<()->Unit>()
 fun addListener(l:()->Unit){listeners+=l}; fun removeListener(l:()->Unit){listeners-=l}
 private fun notifyListeners(){listeners.toList().forEach{runCatching{it()}}}
 private val ticker=object:Runnable{override fun run(){
   val p=player
   if(p!=null&&ready){runCatching{positionMs=p.currentPosition.coerceIn(0,max(durationMs,0))}}
   if(playing)main.postDelayed(this,100)
 }}
 init{prefs.getString("uri",null)?.let{prepare(Uri.parse(it),false)}}
 fun import(uri:Uri){
   runCatching{context.contentResolver.takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION)}
   name=queryName(uri); prefs.edit().putString("uri",uri.toString()).putString("name",name).apply()
   prepare(uri,true)
 }
 private fun key(uri:Uri,suffix:String)="beat:${uri.hashCode()}:$suffix"
 private fun queryName(uri:Uri):String{context.contentResolver.query(uri,arrayOf(OpenableColumns.DISPLAY_NAME),null,null,null)?.use{if(it.moveToFirst())return it.getString(0)?:"Beat"};return uri.lastPathSegment?:"Beat"}
 private fun prepare(uri:Uri,autoplay:Boolean){
   releasePlayer(); currentUri=uri; ready=false; playing=false; error=""; durationMs=0; positionMs=0; peaks=emptyList()
   startMs=prefs.getInt(key(uri,"start"),0).coerceAtLeast(0)
   loop=prefs.getBoolean(key(uri,"loop"),false)
   try{player=MediaPlayer().apply{
     setDataSource(context,uri)
     setOnPreparedListener{mp->
       ready=true; durationMs=mp.duration.coerceAtLeast(0)
       startMs=startMs.coerceIn(0,max(0,durationMs-1000))
       positionMs=startMs; runCatching{mp.seekTo(startMs)}
       if(autoplay)play() else notifyListeners()
     }
     setOnCompletionListener{
       if(loop){positionMs=startMs;runCatching{it.seekTo(startMs);it.start()};playing=true}
       else{playing=false;positionMs=durationMs}
       notifyListeners()
     }
     setOnErrorListener{_,_,_->error="Beat non leggibile";playing=false;ready=false;notifyListeners();true}
     prepareAsync()
   }}catch(e:Exception){error="Beat non leggibile"}
   extractPeaks(uri)
   notifyListeners()
 }
 fun toggle(){if(playing)pause() else play()}
 fun play(){val p=player?:return;if(!ready)return;runCatching{p.start();playing=true};main.removeCallbacks(ticker);main.post(ticker);notifyListeners()}
 fun pause(){runCatching{player?.pause()};playing=false;main.removeCallbacks(ticker);runCatching{positionMs=player?.currentPosition?:positionMs};notifyListeners()}
 /** Seek al secondo esatto e suona da lì. */
 fun playFromSecond(second:Int){
   val ms=(second.coerceAtLeast(0)*1000).coerceIn(0,max(0,durationMs-250))
   positionMs=ms; runCatching{player?.seekTo(ms)}; play()
 }
 fun scrubToSecond(second:Int){
   val ms=(second.coerceAtLeast(0)*1000).coerceIn(0,max(0,durationMs-250))
   positionMs=ms; runCatching{player?.seekTo(ms)}; notifyListeners()
 }
 fun setStartSecond(second:Int){
   startMs=(second.coerceAtLeast(0)*1000).coerceIn(0,max(0,durationMs-1000))
   currentUri?.let{prefs.edit().putInt(key(it,"start"),startMs).apply()}
   notifyListeners()
 }
 fun setStartHere(){setStartSecond(positionMs/1000)}
 fun toggleLoop(){
   loop=!loop
   currentUri?.let{prefs.edit().putBoolean(key(it,"loop"),loop).apply()}
   notifyListeners()
 }
 fun restart(){positionMs=startMs;runCatching{player?.seekTo(startMs)};play()}
 fun change(){pause()}
 private fun releasePlayer(){main.removeCallbacks(ticker);runCatching{player?.release()};player=null}
 fun release(){releasePlayer();playing=false;ready=false}

 /** Onde vere: decodifica PCM in background, 140 picchi compatti. */
 private fun extractPeaks(uri:Uri){
   Thread{
     val result=runCatching{decodePeaks(uri,140)}.getOrNull()?:emptyList()
     main.post{if(currentUri==uri)peaks=result}
   }.apply{isDaemon=true;name="zeno-peaks"}.start()
 }
 private fun decodePeaks(uri:Uri,buckets:Int):List<Float>{
   val ex=MediaExtractor(); ex.setDataSource(context,uri,null)
   var track=-1; var format:MediaFormat?=null
   for(i in 0 until ex.trackCount){val f=ex.getTrackFormat(i);val mime=f.getString(MediaFormat.KEY_MIME)?:"";if(mime.startsWith("audio/")){track=i;format=f;break}}
   if(track<0||format==null){ex.release();return emptyList()}
   ex.selectTrack(track)
   val mime=format.getString(MediaFormat.KEY_MIME)!!
   val durationUs=if(format.containsKey(MediaFormat.KEY_DURATION))format.getLong(MediaFormat.KEY_DURATION) else 0L
   val codec=MediaCodec.createDecoderByType(mime); codec.configure(format,null,null,0); codec.start()
   val peaks=FloatArray(buckets); var inputDone=false; var outputDone=false
   val info=MediaCodec.BufferInfo(); var guard=0
   try{
     while(!outputDone&&guard++<200000){
       if(!inputDone){
         val idx=codec.dequeueInputBuffer(10000)
         if(idx>=0){
           val buf=codec.getInputBuffer(idx)!!
           val size=ex.readSampleData(buf,0)
           if(size<0){codec.queueInputBuffer(idx,0,0,0,MediaCodec.BUFFER_FLAG_END_OF_STREAM);inputDone=true}
           else{codec.queueInputBuffer(idx,0,size,ex.sampleTime,0);ex.advance()}
         }
       }
       val outIdx=codec.dequeueOutputBuffer(info,10000)
       if(outIdx>=0){
         val out=codec.getOutputBuffer(outIdx)
         if(out!=null&&info.size>0&&durationUs>0){
           out.position(info.offset); out.limit(info.offset+info.size); out.order(ByteOrder.LITTLE_ENDIAN)
           val bucket=((info.presentationTimeUs.toDouble()/durationUs)*buckets).toInt().coerceIn(0,buckets-1)
           var peak=peaks[bucket]
           while(out.remaining()>=2){val s=abs(out.short.toInt())/32768f;if(s>peak)peak=s}
           peaks[bucket]=peak
         }
         codec.releaseOutputBuffer(outIdx,false)
         if(info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM!=0)outputDone=true
       }
     }
   }finally{runCatching{codec.stop()};runCatching{codec.release()};ex.release()}
   val maxPeak=peaks.maxOrNull()?:0f
   if(maxPeak<=0f)return emptyList()
   // Riempi buchi brevi per una barra continua.
   var last=0.08f
   return peaks.map{val v=if(it>0f)it/maxPeak else last;last=v;v.coerceIn(0.06f,1f)}
 }
}
