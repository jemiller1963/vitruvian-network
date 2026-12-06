import{previewResponse}from'@/fixtures/preview';import type{ApiResponse}from'@shared/contracts'
export const unauthenticated='UNAUTHENTICATED'
export const isFixturePreview=import.meta.env.VITE_VITRUVIAN_FIXTURE_MODE==='true'
export async function getApi<T>(path:string,signal?:AbortSignal):Promise<T>{if(isFixturePreview)return previewResponse(path)as T;const response=await fetch(`/api/v1${path}`,{signal,headers:{Accept:'application/json'}});if(response.status===401)throw new Error(unauthenticated);if(!response.ok)throw new Error('Observation service unavailable');return((await response.json())as ApiResponse<T>).data}
/** Exchanges the token for the session cookie, which the event stream also travels on. */
export async function createSession(token:string):Promise<void>{const response=await fetch('/api/v1/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});if(!response.ok)throw new Error(unauthenticated)}
