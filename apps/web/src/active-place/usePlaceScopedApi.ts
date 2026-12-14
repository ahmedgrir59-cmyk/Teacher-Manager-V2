import { useCallback, useEffect, useRef } from "react";
import { api } from "../api.js";
import { useActivePlace } from "./ActivePlaceProvider.js";

function isAbortError(error:unknown){return error instanceof DOMException&&error.name==="AbortError";}

export function usePlaceScopedApi(){
  const context=useActivePlace();
  const generationRef=useRef(context.generation);
  const placeRef=useRef(context.activePlaceId);
  const controllers=useRef(new Set<AbortController>());
  generationRef.current=context.generation;
  placeRef.current=context.activePlaceId;

  useEffect(()=>{
    for(const controller of controllers.current)controller.abort();
    controllers.current.clear();
  },[context.generation]);

  useEffect(()=>()=>{
    for(const controller of controllers.current)controller.abort();
    controllers.current.clear();
  },[]);

  const request=useCallback(async<T>(path:string,init:RequestInit={}):Promise<T|undefined>=>{
    const startedAt=context.generation,startedPlace=context.activePlaceId;
    if(generationRef.current!==startedAt||placeRef.current!==startedPlace)return undefined;
    const controller=new AbortController();
    controllers.current.add(controller);
    const upstream=init.signal;
    const abort=()=>controller.abort();
    if(upstream){
      if(upstream.aborted)controller.abort();
      else upstream.addEventListener("abort",abort,{once:true});
    }
    try{
      const value=await api<T>(path,{...init,signal:controller.signal});
      if(controller.signal.aborted||generationRef.current!==startedAt||placeRef.current!==startedPlace)return undefined;
      return value;
    }catch(error){
      if(controller.signal.aborted||generationRef.current!==startedAt||placeRef.current!==startedPlace||isAbortError(error))return undefined;
      throw error;
    }finally{
      controllers.current.delete(controller);
      upstream?.removeEventListener("abort",abort);
    }
  },[context.generation,context.activePlaceId]);

  return {...context,request};
}
