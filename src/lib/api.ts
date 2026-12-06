import{previewResponse}from'@/fixtures/preview';import type{ApiResponse}from'@shared/contracts'
export const unauthenticated='UNAUTHENTICATED'
/** An error the console can show verbatim: `code` is the API's, `message` the wrapper's. */
export class ApiError extends Error{constructor(readonly code:string,message:string,readonly status:number){super(message)}}
/** Keeps the API's own error code and message, so a wrapper refusal reads as one. */
async function apiError(response:Response,fallback:string):Promise<ApiError>{const failure=(await response.json().catch(()=>null))as{error?:{code?:string;message?:string}}|null;return new ApiError(failure?.error?.code??'REQUEST_FAILED',failure?.error?.message??fallback,response.status)}
export const isFixturePreview=import.meta.env.VITE_VITRUVIAN_FIXTURE_MODE==='true'
export async function getApi<T>(path:string,signal?:AbortSignal):Promise<T>{if(isFixturePreview)return previewResponse(path)as T;const response=await fetch(`/api/v1${path}`,{signal,headers:{Accept:'application/json'}});if(response.status===401)throw new Error(unauthenticated);if(!response.ok)throw await apiError(response,'Observation service unavailable');return((await response.json())as ApiResponse<T>).data}
/** Exchanges the token for the session cookie, which the event stream also travels on. */
export async function createSession(token:string):Promise<void>{const response=await fetch('/api/v1/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});if(!response.ok)throw new Error(unauthenticated)}
/** Writes are never faked: a preview build has no wrapper to call. */
export async function postApi<T>(path:string,body?:unknown):Promise<T>{
  if(isFixturePreview)throw new ApiError('CONSOLE_DISABLED','This is a fixture preview: it has no control plane to call.',503)
  const response=await fetch(`/api/v1${path}`,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body??{})})
  if(response.status===401)throw new Error(unauthenticated)
  if(!response.ok)throw await apiError(response,'The control plane refused the request.')
  return((await response.json())as ApiResponse<T>).data
}
