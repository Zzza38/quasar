import { notFound } from 'next/navigation';
import { IN_WEBGFA } from '@/lib/base-path';
import { ToolbarBlock } from './toolbar-block';
import './toolbar-block.css';

export default function ToolbarBlockPage() {
  if (!IN_WEBGFA) notFound();
  return <ToolbarBlock />;
}
