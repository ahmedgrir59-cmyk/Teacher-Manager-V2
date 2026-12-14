import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api.js";

type Place={id:string;name:string;status:string};
type ContextPayload={places:Place[];activePlaceId:string|null;status:string;currentShift?:unknown|null};
type SelectPayload={activePlaceId:string;currentShift:unknown};
type Value=ContextPayload&{generation:number;loading:boolean;refresh:()=>Promise<void>;selectPlace:(placeId:string)=>Promise<void>};
const Ctx=createContext<Value|null>(null);

export function ActivePlaceProvider({children}:{children:ReactNode}){
  const [state,setState]=useState<ContextPayload>({places:[],activePlaceId:null,status:"UNINITIALIZED",currentShift:null});
  const [loading,setLoading]=useState(false);
  const [generation,setGeneration]=useState(0);
  const generationRef=useRef(0);
  const controller=useRef<AbortController|null>(null);

  const beginGeneration=useCallback(()=>{
    const next=++generationRef.current;
    setGeneration(next);
    controller.current?.abort();
    const nextController=new AbortController();
    controller.current=nextController;
    return {generation:next,signal:nextController.signal};
  },[]);

  const refresh=useCallback(async()=>{
    const request=beginGeneration();
    setLoading(true);
    try{
      const data=await api<ContextPayload>("/api/v1/auth/operational-context",{signal:request.signal});
      if(request.generation===generationRef.current&&!request.signal.aborted)setState(data);
    }catch(error){
      if(!request.signal.aborted&&request.generation===generationRef.current)throw error;
    }finally{
      if(request.generation===generationRef.current)setLoading(false);
    }
  },[beginGeneration]);

  const selectPlace=useCallback(async(placeId:string)=>{
    const request=beginGeneration();
    setLoading(true);
    try{
      const selected=await api<SelectPayload>("/api/v1/auth/operational-context/select",{method:"POST",body:JSON.stringify({placeId}),signal:request.signal});
      if(request.generation!==generationRef.current||request.signal.aborted)return;
      setState(previous=>({...previous,activePlaceId:selected.activePlaceId,currentShift:selected.currentShift,status:"READY"}));
    }catch(error){
      if(!request.signal.aborted&&request.generation===generationRef.current)throw error;
    }finally{
      if(request.generation===generationRef.current)setLoading(false);
    }
  },[beginGeneration]);

  useEffect(()=>{void refresh().catch(()=>{});return()=>controller.current?.abort();},[refresh]);
  const value=useMemo(()=>({...state,generation,loading,refresh,selectPlace}),[state,generation,loading,refresh,selectPlace]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useActivePlace(){const v=useContext(Ctx);if(!v)throw new Error("ActivePlaceProvider missing");return v;}
