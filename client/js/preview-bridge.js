import { state, currentStepObj, currentEventScope, runtimeBusy } from './state.js';
import { apiJson } from './api.js';
import { injectHtmlHeadSnippet } from './preview-theme.js';
import {
  PREVIEW_BRIDGE_CHANNEL,
  PREVIEW_BRIDGE_MESSAGE,
  isPreviewBridgeRequestAllowed,
  tutorialEventMatchesScope,
} from '../../shared/event-contract.js';
import { describeTutorialEventPreview } from './tutorial-events.js';

const MAX_PENDING_EVENTS = 50;

let activeIframe = null;
let iframeReady = false;
let pendingEvents = [];
let listenerInstalled = false;
let cachedScopeKey = null;
const appliedEventSeqs = new Set();
const appliedEventSeqOrder = [];
const cached = {
  workspace: null,
  command: null,
  terminal: null,
  runtime: null,
  liveState: null,
  progressClearedAt: null,
  lastSeq: 0,
};

function bridgeScriptTag() {
  const config = JSON.stringify({
    channel: PREVIEW_BRIDGE_CHANNEL,
    types: PREVIEW_BRIDGE_MESSAGE,
  });
  return `<script>(function(){
    var cfg=${config};
    var CHANNEL=cfg.channel;
    var M=cfg.types;
    var state={snapshot:null,events:[]};
    var pending=[];
    var listenersReady=false;
    var requestSeq=0;
    var pendingRequests={};
    function emit(name, detail){
      if(listenersReady){
        try{ window.dispatchEvent(new CustomEvent(name,{detail:detail})); }catch(e){}
      }else{
        pending.push([name,detail]);
      }
    }
    function flush(){
      listenersReady=true;
      var items=pending;
      pending=[];
      for(var i=0;i<items.length;i++){
        try{ window.dispatchEvent(new CustomEvent(items[i][0],{detail:items[i][1]})); }catch(e){}
      }
    }
    if(document.readyState==='loading'){
      document.addEventListener('DOMContentLoaded', flush);
    }else{
      listenersReady=true;
    }
    window.addEventListener('message', function(event){
      var data=event.data;
      if(!data || data.channel!==CHANNEL || event.source!==window.parent) return;
      if(data.type===M.SNAPSHOT){
        state.snapshot=data.snapshot||null;
        emit('multilab-preview-snapshot', state.snapshot);
        return;
      }
      if(data.type===M.EVENT){
        state.events.push(data.event);
        if(state.events.length>200) state.events.shift();
        emit('multilab-preview-event', data.event);
        return;
      }
      if(data.type===M.RESPONSE){
        var entry=pendingRequests[data.requestId];
        delete pendingRequests[data.requestId];
        if(entry){
          if(data.error) entry.reject(new Error(String(data.error)));
          else entry.resolve(data.result===undefined?null:data.result);
        }
        emit('multilab-preview-response', data);
      }
    });
    var api={
      channel: CHANNEL,
      getSnapshot: function(){ return state.snapshot; },
      getEvents: function(){ return state.events.slice(); },
      request: function(action, payload){
        return new Promise(function(resolve,reject){
          var requestId=String(++requestSeq)+'-'+Math.random().toString(36).slice(2);
          pendingRequests[requestId]={resolve:resolve,reject:reject};
          window.parent.postMessage({
            channel:CHANNEL,
            type:M.REQUEST,
            requestId:requestId,
            action:String(action||''),
            payload:payload===undefined?null:payload
          }, '*');
        });
      },
      refresh: function(){ return api.request('refresh', null); }
    };
    window.MultiLabPreview=api;
    window.parent.postMessage({channel:CHANNEL,type:M.READY}, '*');
  })();</script>`;
}

export function injectPreviewBridge(html) {
  const source = String(html || '');
  if (source.includes(PREVIEW_BRIDGE_CHANNEL) && source.includes('window.MultiLabPreview')) {
    return source;
  }
  return injectHtmlHeadSnippet(source, bridgeScriptTag());
}

function currentPreviewScope() {
  return currentEventScope();
}

function scopeKey(scope) {
  return `${scope.tutorialId ?? ''}\u0000${scope.stepId ?? ''}\u0000${scope.generation ?? ''}`;
}

function resetCachedState() {
  cached.workspace = null;
  cached.command = null;
  cached.terminal = null;
  cached.runtime = null;
  cached.liveState = null;
  cached.progressClearedAt = null;
  cached.lastSeq = 0;
  appliedEventSeqs.clear();
  appliedEventSeqOrder.length = 0;
}

export function resetPreviewBridgeState() {
  cachedScopeKey = null;
  resetCachedState();
  pendingEvents = [];
}

function syncCachedScope(scope = currentPreviewScope()) {
  const key = scopeKey(scope);
  if (key !== cachedScopeKey) {
    cachedScopeKey = key;
    resetCachedState();
  }
  return scope;
}

function snapshotProgress(progress) {
  if (!progress || typeof progress !== 'object') return null;
  const cloneMap = value => (
    value && typeof value === 'object' ? { ...value } : {}
  );
  return {
    current_step: progress.current_step ?? null,
    visited: Array.isArray(progress.visited) ? progress.visited.slice(0, 200) : [],
    completed: cloneMap(progress.completed),
    test_passed: cloneMap(progress.test_passed),
    editable: cloneMap(progress.editable),
    updated_at: progress.updated_at ?? null,
  };
}

export function buildPreviewSnapshot(scope = currentPreviewScope()) {
  syncCachedScope(scope);
  const step = currentStepObj();
  const total = Array.isArray(state.currentTutorial?.steps) ? state.currentTutorial.steps.length : 0;
  return {
    version: 1,
    channel: PREVIEW_BRIDGE_CHANNEL,
    scope: { ...scope },
    at: Date.now(),
    step: {
      index: typeof state.currentStep === 'number' ? state.currentStep : null,
      id: step?.id || null,
      title: step?.title || null,
      editable: Boolean(state.currentStepAccess?.editable),
      total,
    },
    progress: snapshotProgress(state.currentProgress),
    commandBusy: runtimeBusy(),
    command: cached.command,
    workspace: cached.workspace,
    terminal: cached.terminal,
    runtime: cached.runtime,
    liveState: cached.liveState,
    lastSeq: cached.lastSeq,
  };
}

function sendToIframe(payload) {
  const target = activeIframe?.contentWindow;
  if (!target) return false;
  try {
    target.postMessage({ channel: PREVIEW_BRIDGE_CHANNEL, ...payload }, '*');
    return true;
  } catch {
    return false;
  }
}

function sendSnapshot() {
  const snapshot = buildPreviewSnapshot();
  sendToIframe({ type: PREVIEW_BRIDGE_MESSAGE.SNAPSHOT, snapshot });
  return snapshot;
}

async function handleMessage(event) {
  const iframeWindow = activeIframe?.contentWindow;
  if (!iframeWindow || event.source !== iframeWindow) return;
  const data = event.data;
  if (!data || data.channel !== PREVIEW_BRIDGE_CHANNEL) return;

  if (data.type === PREVIEW_BRIDGE_MESSAGE.READY) {
    iframeReady = true;
    sendSnapshot();
    const queued = pendingEvents;
    pendingEvents = [];
    const scope = currentPreviewScope();
    for (const queuedEvent of queued) {
      if (tutorialEventMatchesScope(queuedEvent, scope)) {
        sendToIframe({ type: PREVIEW_BRIDGE_MESSAGE.EVENT, event: queuedEvent });
      }
    }
    return;
  }

  if (data.type === PREVIEW_BRIDGE_MESSAGE.REQUEST) {
    const requestId = typeof data.requestId === 'string' && data.requestId ? data.requestId : null;
    if (!requestId) return;
    if (!isPreviewBridgeRequestAllowed(data.action)) {
      sendToIframe({
        type: PREVIEW_BRIDGE_MESSAGE.RESPONSE,
        requestId,
        error: 'request_not_allowed',
      });
      return;
    }
    if (data.action === 'refresh') {
      const scope = currentPreviewScope();
      if (scope.tutorialId && scope.stepId) {
        try {
          const result = await apiJson('/api/live-state/refresh', {
            tutorial: scope.tutorialId,
            step: scope.stepId,
            generation: scope.generation,
          });
          if (result?.event) publishPreviewEvent(result.event);
        } catch {
          // The snapshot resync still works when no live state producer is available.
        }
      }
      const snapshot = sendSnapshot();
      sendToIframe({
        type: PREVIEW_BRIDGE_MESSAGE.RESPONSE,
        requestId,
        result: snapshot,
      });
    }
  }
}

function installListener() {
  if (listenerInstalled || typeof window === 'undefined') return;
  window.addEventListener('message', handleMessage);
  listenerInstalled = true;
}

export function attachPreviewBridge(iframe) {
  activeIframe = iframe || null;
  iframeReady = false;
  pendingEvents = [];
  installListener();
}

export function detachPreviewBridge(iframe = null) {
  if (iframe && activeIframe !== iframe) return;
  activeIframe = null;
  iframeReady = false;
  pendingEvents = [];
}

export function publishPreviewEvent(rawEvent) {
  if (!rawEvent || typeof rawEvent !== 'object') return false;
  const scope = syncCachedScope(currentPreviewScope());
  if (!tutorialEventMatchesScope(rawEvent, scope)) return false;
  const seq = Number(rawEvent.seq);
  if (Number.isFinite(seq) && seq > 0) {
    if (appliedEventSeqs.has(seq)) return false;
    appliedEventSeqs.add(seq);
    appliedEventSeqOrder.push(seq);
    if (appliedEventSeqOrder.length > 200) {
      appliedEventSeqs.delete(appliedEventSeqOrder.shift());
    }
  }

  cached.lastSeq = Math.max(cached.lastSeq, Number(rawEvent.seq) || 0);
  const previewUpdate = describeTutorialEventPreview(rawEvent);
  if (previewUpdate) cached[previewUpdate.field] = previewUpdate.value;

  if (!activeIframe) return true;
  if (iframeReady) {
    sendToIframe({ type: PREVIEW_BRIDGE_MESSAGE.EVENT, event: rawEvent });
  } else {
    pendingEvents.push(rawEvent);
    if (pendingEvents.length > MAX_PENDING_EVENTS) {
      pendingEvents.splice(0, pendingEvents.length - MAX_PENDING_EVENTS);
    }
  }
  return true;
}

export function previewBridgeDebugState() {
  return {
    attached: Boolean(activeIframe),
    ready: iframeReady,
    pendingEvents: pendingEvents.length,
    scope: currentPreviewScope(),
    cached: { ...cached },
  };
}
