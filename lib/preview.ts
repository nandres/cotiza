import 'server-only';

export function previewEnabled(): boolean {
  return process.env.COTIZA_PREVIEW === '1';
}
