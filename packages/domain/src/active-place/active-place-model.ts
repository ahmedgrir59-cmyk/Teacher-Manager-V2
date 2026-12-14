export type ActivePlaceStatus = "UNINITIALIZED"|"LOADING"|"NEEDS_SELECTION"|"READY"|"SWITCHING_CLOSING"|"SWITCHING_OPENING"|"ERROR";
export type ActivePlaceState = { status: ActivePlaceStatus; activePlaceId: string|null; pendingPlaceId: string|null; generation: number; error: string|null };
export const initialActivePlaceState: ActivePlaceState = {status:"UNINITIALIZED",activePlaceId:null,pendingPlaceId:null,generation:0,error:null};
export function startPlaceSwitch(state: ActivePlaceState, placeId: string): ActivePlaceState {
  if (state.activePlaceId === placeId && state.status === "READY") return state;
  return {...state,status:state.activePlaceId?"SWITCHING_CLOSING":"SWITCHING_OPENING",pendingPlaceId:placeId,generation:state.generation+1,error:null};
}
export function commitPlaceSwitch(state: ActivePlaceState, placeId: string, generation: number): ActivePlaceState {
  if (generation !== state.generation || state.pendingPlaceId !== placeId) return state;
  return {...state,status:"READY",activePlaceId:placeId,pendingPlaceId:null,error:null};
}
export function failPlaceSwitch(state: ActivePlaceState, generation: number, message: string): ActivePlaceState {
  if (generation !== state.generation) return state;
  return {...state,status:"ERROR",pendingPlaceId:null,error:message};
}
export function canCommitGeneration(currentGeneration:number,responseGeneration:number): boolean { return currentGeneration===responseGeneration; }
