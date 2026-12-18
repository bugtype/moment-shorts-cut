// Isolated transaction fixture, not a full IndexedDB implementation.
// Enqueue exceptions alone do not abort; asynchronous failures and abort() do.
// Some supported Node versions clone File as a plain Blob, losing the name.
const copy = value => value instanceof File
  ? new File([value], value.name, {type:value.type, lastModified:value.lastModified})
  : structuredClone(value);
export function createMediaStorageFixture(initial = []) {
  const records=new Map(initial),attempts=[],failures=[],openFailures=[],enqueueFailures=[],events=[];
  const db={close(){},transaction(name,mode){
    if(mode!=='readwrite'){
      const tx={objectStore:()=>({get(key){
        const request={};
        queueMicrotask(()=>{request.result=copy(records.get(key));request.onsuccess?.();tx.oncomplete?.();});
        return request;
      }})};
      return tx;
    }
    const tx={},changes=[],failure=failures.shift(),enqueueFailure=enqueueFailures.shift();attempts.push(changes);
    let aborted=false;
    tx.abort=()=>{aborted=true;};
    function enqueue(key,value){
      if(enqueueFailure?.key===key)throw enqueueFailure.error;
      changes.push([key,copy(value)]);
    }
    tx.objectStore=()=>({put:(value,key)=>enqueue(key,value),delete:key=>enqueue(key,null)});
    queueMicrotask(()=>{
      if(!aborted&&failure){tx.error=failure;events.push('error');tx.onerror?.();aborted=true;}
      if(aborted){events.push('abort');tx.onabort?.();return;}
      for(const [key,value] of changes)value===null?records.delete(key):records.set(key,value);
      events.push('complete');tx.oncomplete?.();
    });
    return tx;
  }};
  const factory={open(){
    const request={},failure=openFailures.shift();
    queueMicrotask(()=>{if(failure){request.error=failure;request.onerror();}else{request.result=db;request.onsuccess();}});
    return request;
  }};
  return {factory,records,attempts,failures,openFailures,enqueueFailures,events};
}
