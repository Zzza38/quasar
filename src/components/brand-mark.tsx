import { cn } from '@/lib/utils';

export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  return <svg viewBox="6 0 116 116" width={size} height={size} aria-hidden="true" focusable="false" className={cn('shrink-0 select-none', className)}>
    <path fill="currentColor" d="M74 18A44 44 0 1 0 59 103H111L94 85Q105 70 103 53L84 61C84 74 73 84 59 84A25 25 0 1 1 64 35Z" />
    <path data-slot="brand-jet" className="fill-[#385aff] dark:fill-[#6a97ff]" d="M110.6 12.4C111.4 12 112 12.6 111.6 13.4C101.8 29.8 101.6 31.8 110.6 47.4C111 48.2 110.4 48.8 109.6 48.6C92.6 40.6 90.4 41.6 77 51.2L49.2 70.8C47.6 72 46 70.4 47.2 68.8L70.8 42C81.6 30.4 82.6 29 77.4 15.4C77.2 14.6 77.8 14.2 78.6 14.6C93.2 22.6 95.2 22.2 110.6 12.4Z" />
  </svg>;
}
