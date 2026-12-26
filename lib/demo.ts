import { calculateAmounts, currentMonth, defaultProfile, normalizeClient, normalizeProfile, normalizeQuote, normalizeService, today } from './domain';
import type { Client, Quote, Service, WorkspaceData } from './types';

export const demoKey = 'cotiza:demo:v1';
type DemoState = Pick<WorkspaceData, 'clients' | 'services' | 'quotes' | 'profile'> & { sequence: number };
type StorageAdapter = Pick<Storage, 'getItem' | 'setItem'>;
const person = { name: 'Alex Demo', email: 'alex@example.test' };
const identity = () => ({ id: crypto.randomUUID(), createdAt: new Date().toISOString() });

function saveQuote(state: DemoState, body: unknown, previous?: Quote) {
  const currency = state.profile.currency;
  const fields = normalizeQuote(body, currency);
  const client = state.clients.find(c => c.id === fields.clientId);
  if (!client) throw new Error('Elige un cliente de la lista antes de guardar.');
  const quote: Quote = {
    ...fields, ...calculateAmounts(fields.items, fields.discountPercent, currency),
    ...(previous ? { id: previous.id, number: previous.number, createdAt: previous.createdAt }
      : { ...identity(), number: 'DEMO-' + String(++state.sequence).padStart(3, '0') }),
    client: { ...client }, business: { ...state.profile }, currency, status: 'draft',
    token: null, responseNote: '', updatedAt: new Date().toISOString(),
  };
  if (previous) state.quotes[state.quotes.indexOf(previous)] = quote;
  else state.quotes.unshift(quote);
}

function addExample(state: DemoState) {
  const client = state.clients[0] || { ...identity(), ...normalizeClient({ name: 'Café Jacarandá', email: 'cafe@example.test' }) };
  if (!state.clients.length) state.clients.push(client);
  const next = new Date(today() + 'T12:00:00Z');
  next.setUTCDate(next.getUTCDate() + 15);
  const pyg = state.profile.currency === 'PYG';
  saveQuote(state, {
    title: 'Instalación de aire acondicionado', clientId: client.id,
    items: [{ description: 'Instalación y prueba', quantity: 1, unitPrice: pyg ? 350000 : 50 },
      { description: 'Materiales', quantity: 1, unitPrice: pyg ? 150000 : 20 }],
    discountPercent: 10, validUntil: next.toISOString().slice(0, 10), notes: '', terms: state.profile.defaultTerms,
  });
}

function createState(): DemoState {
  const state: DemoState = {
    profile: { ...defaultProfile(person.email, person.name), businessName: 'Clima Sur · Demo' },
    clients: [], services: [
      { ...identity(), name: 'Instalación y prueba', description: 'Colocación y puesta en marcha', price: 350000, unit: 'servicio' },
      { ...identity(), name: 'Mantenimiento', description: 'Limpieza y revisión', price: 120000, unit: 'servicio' },
    ], quotes: [], sequence: 0,
  };
  addExample(state);
  return state;
}

function updateList<T extends Client | Service>(list: T[], method: string, id: string | undefined, fields: () => Omit<T, 'id' | 'createdAt'>) {
  if (method === 'POST' && !id) {
    list.unshift({ ...identity(), ...fields() } as T);
    return;
  }
  const index = list.findIndex(item => item.id === id);
  if (index < 0) throw new Error('Este elemento ya no está disponible.');
  if (method === 'DELETE') list.splice(index, 1);
  else if (method === 'PATCH') Object.assign(list[index], fields());
  else throw new Error('Acción no disponible en la demo.');
}

function apply(state: DemoState, path: string, method: string, body: unknown) {
  const [, resource, id, action] = path.split('/');
  if (path === '/profile' && method === 'PUT') {
    const profile = normalizeProfile(body);
    if (profile.currency !== state.profile.currency && (state.sequence || state.services.length)) throw new Error('La moneda está vinculada a los presupuestos y servicios.');
    state.profile = profile;
  } else if (resource === 'clients') {
    updateList(state.clients, method, id, () => normalizeClient(body));
  } else if (resource === 'services') {
    updateList(state.services, method, id, () => normalizeService(body, state.profile.currency));
  } else if (path === '/demo' && method === 'POST') {
    addExample(state);
  } else if (path === '/quotes' && method === 'POST') {
    saveQuote(state, body);
  } else if (resource === 'quotes' && id) {
    const quote = state.quotes.find(q => q.id === id);
    if (!quote) throw new Error('El presupuesto ya no está disponible.');
    if (method === 'DELETE') state.quotes.splice(state.quotes.indexOf(quote), 1);
    else if (method === 'PATCH' && !action && quote.status === 'draft') saveQuote(state, body, quote);
    else if (method === 'POST' && action === 'simulate') {
      quote.status = quote.status === 'draft' ? 'accepted' : 'draft';
      quote.updatedAt = new Date().toISOString();
    } else throw new Error('Acción no disponible en la demo.');
  } else throw new Error('Acción no disponible en la demo.');
}

// The demo has a single, versioned storage key. It never falls back to an HTTP endpoint.
export async function demoApi<T = unknown>(path: string, method = 'GET', body?: unknown, storage?: StorageAdapter): Promise<T> {
  const reset = path === '/reset' && method === 'POST';
  let raw: string | null;
  let state: DemoState;
  try {
    storage ??= window.localStorage;
    raw = reset ? null : storage.getItem(demoKey);
  } catch {
    throw new Error('Activa el almacenamiento de este navegador para usar la demo.');
  }
  try {
    state = raw ? JSON.parse(raw) : createState();
    if (!state.profile || !Array.isArray(state.quotes) || !Array.isArray(state.clients) || !Array.isArray(state.services) || !Number.isInteger(state.sequence)) throw new Error();
  } catch {
    throw new Error('No se pudo abrir la demo. Reiníciala para recuperar el ejemplo.');
  }
  if (!reset && !(path === '/workspace' && method === 'GET')) apply(state, path, method, body);
  if (!raw || method !== 'GET') {
    try { storage.setItem(demoKey, JSON.stringify(state)); }
    catch { throw new Error('No se guardaron los cambios. Revisa el espacio y los permisos del navegador.'); }
  }
  const data: WorkspaceData = {
    profile: state.profile, clients: state.clients, services: state.services, quotes: state.quotes,
    currencyLocked: state.sequence > 0 || state.services.length > 0, user: person,
    usage: { used: state.sequence, limit: 3, month: currentMonth(), plan: 'free' },
    billing: { enabled: false, monthlyPrice: 4.99, annualPrice: 49.90 },
  };
  return data as T;
}
