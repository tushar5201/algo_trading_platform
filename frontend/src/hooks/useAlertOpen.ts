import { useState } from 'react';

/**
 * Open/closed state for something that should pop open by itself when an alert appears
 * (for example the broker login window when the session has expired) and can also be opened by hand.
 *
 * `alertKey` is null while there is nothing to show. When it becomes a value, or changes to a
 * different value, the window opens. If the user closes it, it stays closed for that same alert.
 *
 * The change is noticed while rendering instead of in an effect, so the page does not render twice
 * with the old state first.
 */
export function useAlertOpen(alertKey: string | null) {
    const [open, setOpen] = useState(false);
    const [seen, setSeen] = useState<string | null>(null);
    if (alertKey !== seen) {
        setSeen(alertKey);
        if (alertKey !== null) setOpen(true);
    }
    return [open, setOpen] as const;
}