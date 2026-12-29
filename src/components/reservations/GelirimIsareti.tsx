import { Check } from 'lucide-react';
import { reminderReply } from '@/lib/panelGun';
import { cn } from '@/utils/cn';
import type { Reservation } from '@/types';

/** Hatırlatmaya "Gelirim" diyen müşterinin adının yanındaki ✓ (kural: reminderReply). */
export function GelirimIsareti({ r, now, className }: { r: Reservation; now: Date; className?: string }) {
    if (reminderReply(r, now) !== 'yes') return null;
    return (
        <Check className={cn('w-3.5 h-3.5 flex-shrink-0', className)} strokeWidth={3} role="img" aria-label="Gelirim dedi">
            <title>Hatırlatmaya “Gelirim” dedi</title>
        </Check>
    );
}
