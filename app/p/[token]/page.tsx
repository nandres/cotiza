import { previewEnabled } from '@/lib/preview';
import { redirect } from 'next/navigation';
import PublicQuoteView from './PublicQuoteView';

export default async function PublicQuotePage({ params }: { params: Promise<{ token: string }> }) {
  if (previewEnabled()) redirect('/acceso');
  const { token } = await params;
  return <PublicQuoteView token={token} />;
}
