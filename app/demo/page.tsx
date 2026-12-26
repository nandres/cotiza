import { notFound } from 'next/navigation';
import { previewEnabled } from '@/lib/preview';
import CotizaApp from '../app/CotizaApp';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Demo de Cotiza', robots: { index: false } };

export default function DemoPage() {
  if (!previewEnabled()) notFound();
  return <CotizaApp demo />;
}
