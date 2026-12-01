/* Kasir Pro Android bridge: download, print, clipboard via native app */
(function(){
  if(!window.AndroidApp)return;
  var A=window.AndroidApp;
  window.print=function(){A.print()};
  var cp={writeText:function(t){A.copy(String(t));return Promise.resolve()},readText:function(){return Promise.resolve(A.paste())}};
  try{Object.defineProperty(navigator,'clipboard',{value:cp,configurable:true})}catch(e){}
  function save(href,name){
    fetch(href).then(function(r){return r.blob()}).then(function(b){
      var fr=new FileReader();fr.onload=function(){var s=String(fr.result);A.save(name||'file',b.type||'application/octet-stream',s.slice(s.indexOf(',')+1))};fr.readAsDataURL(b)
    }).catch(function(){var en=false;try{en=localStorage.getItem('kasirpro_lang')=='en'}catch(e){}alert(en?'Failed to save file':'Gagal menyimpan file')});
  }
  var oc=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){
    var h=this.href||'';
    if(/^(blob|data):/.test(h)){save(h,this.getAttribute('download'));return}
    return oc.apply(this,arguments);
  };
  var od=EventTarget.prototype.dispatchEvent;
  EventTarget.prototype.dispatchEvent=function(ev){
    if(this instanceof HTMLAnchorElement&&ev&&ev.type=='click'&&/^(blob|data):/.test(this.href||'')){save(this.href,this.getAttribute('download'));return true}
    return od.apply(this,arguments);
  };
})();
