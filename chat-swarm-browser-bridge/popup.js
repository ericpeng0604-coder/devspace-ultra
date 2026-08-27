const baseUrlEl = document.getElementById('baseUrl');
const runtimeProfileEl = document.getElementById('runtimeProfile');
const inviteEl = document.getElementById('invite');
const activateBtn = document.getElementById('activate');
const statusEl = document.getElementById('status');
const swarmIdEl = document.getElementById('swarmId');
const goalIdEl = document.getElementById('goalId');
const goalPromptEl = document.getElementById('goalPrompt');
const taskKeyEl = document.getElementById('taskKey');
const workPoolRefEl = document.getElementById('workPoolRef');
const startGoalBtn = document.getElementById('startGoal');
const controllerStatusEl = document.getElementById('controllerStatus');

const setStatus = (text) => { statusEl.textContent = text; };
const setControllerStatus = (text) => { controllerStatusEl.textContent = text; };

function normalizeBaseUrl(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('Enter your DevSpace base URL.');
  const parsed = new URL(raw);
  const localHttp = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !localHttp) throw new Error('Use HTTPS, or HTTP only for localhost.');
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('Base URL cannot contain credentials, query parameters, or a fragment.');
  return raw;
}

async function getSavedConfig() {
  const { lastInviteCode, devspaceBaseUrl, devspaceRuntimeProfile } = await chrome.storage.local.get(['lastInviteCode', 'devspaceBaseUrl', 'devspaceRuntimeProfile']);
  if (lastInviteCode) inviteEl.value = lastInviteCode;
  const profile = chatSwarmProfileById(devspaceRuntimeProfile) || chatSwarmProfileForBaseUrl(devspaceBaseUrl) || chatSwarmProfileById('production');
  runtimeProfileEl.value = profile.id;
  baseUrlEl.value = profile.baseUrl;
}

runtimeProfileEl.addEventListener('change', () => {
  const profile = chatSwarmProfileById(runtimeProfileEl.value);
  if (!profile) return;
  baseUrlEl.value = profile.baseUrl;
  setStatus(`Selected ${profile.label} :${new URL(profile.baseUrl).port} (${profile.workerScope})`);
});

activateBtn.addEventListener('click', async () => {
  let baseUrl;
  try { baseUrl = normalizeBaseUrl(baseUrlEl.value); }
  catch (error) {
    setStatus(error.message);
    return;
  }
  const inviteCode = inviteEl.value.trim().toUpperCase();
  if (!/^[A-F0-9]{12,64}$/.test(inviteCode)) {
    setStatus('Invalid invite code.');
    return;
  }
  activateBtn.disabled = true;
  setStatus('Activating…');
  try {
    const profile = chatSwarmProfileById(runtimeProfileEl.value) || chatSwarmProfileForBaseUrl(baseUrl);
    if (!profile || profile.baseUrl !== baseUrl) throw new Error('Select PROD or TEST; custom base URLs are disabled for this isolated bridge.');
    await chrome.storage.local.set({ lastInviteCode: inviteCode, devspaceBaseUrl: baseUrl, devspaceRuntimeProfile: profile.id });
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active tab.');
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['profiles.js', 'content.js'] });
    const result = await chrome.tabs.sendMessage(tab.id, { type: 'chat-swarm-activate', inviteCode, baseUrl, runtimeProfile: profile.id });
    if (!result?.ok) throw new Error(result?.error || 'Activation failed.');
    setStatus(`PASS: ${profile.label} :${new URL(profile.baseUrl).port} ${result.workerId} parked`);
  } catch (error) {
    setStatus(`FAIL: ${error?.message || error}`);
  } finally {
    activateBtn.disabled = false;
  }
});

startGoalBtn.addEventListener('click', async () => {
  let baseUrl;
  try { baseUrl = normalizeBaseUrl(baseUrlEl.value); }
  catch (error) {
    setControllerStatus(error.message);
    return;
  }
  const profile = chatSwarmProfileById(runtimeProfileEl.value) || chatSwarmProfileForBaseUrl(baseUrl);
  if (!profile || profile.id !== 'test' || profile.baseUrl !== baseUrl) {
    setControllerStatus('FAIL: Browser-Native Controller Start is TEST-only.');
    return;
  }
  const payload = {
    swarmId: swarmIdEl.value.trim(),
    goalId: goalIdEl.value.trim(),
    prompt: goalPromptEl.value.trim(),
    taskKey: taskKeyEl.value.trim(),
    workPoolRef: workPoolRefEl.value.trim() || undefined,
  };
  if (!payload.swarmId || !payload.goalId || !payload.prompt || !payload.taskKey) {
    setControllerStatus('FAIL: swarm ID, Goal ID, prompt, and task key are required.');
    return;
  }
  startGoalBtn.disabled = true;
  setControllerStatus('Starting Goal…');
  try {
    const response = await fetch(`${baseUrl}/chat-swarm/browser-controller-start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
    if (data.browserControllerStart !== 'PASS' || data.mcpRequired !== 'NO' || data.leg001Dispatched !== 'PASS') {
      throw new Error('Controller Start contract markers were not PASS.');
    }
    setControllerStatus('PASS: BROWSER_CONTROLLER_START • MCP_REQUIRED=NO • LEG_001_DISPATCHED=PASS');
  } catch (error) {
    setControllerStatus(`FAIL: ${error?.message || error}`);
  } finally {
    startGoalBtn.disabled = false;
  }
});

void getSavedConfig();
