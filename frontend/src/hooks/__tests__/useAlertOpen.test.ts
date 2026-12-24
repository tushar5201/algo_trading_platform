import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAlertOpen } from '../useAlertOpen';

const setup = (key: string | null) =>
    renderHook(({ k }) => useAlertOpen(k), { initialProps: { k: key } });

describe('useAlertOpen', () => {
    it('is closed while there is no alert', () => {
        const { result, rerender } = setup(null);
        expect(result.current[0]).toBe(false);
        rerender({ k: null });
        expect(result.current[0]).toBe(false);
    });

    it('opens when an alert appears, also when it is there from the first render', () => {
        const later = setup(null);
        later.rerender({ k: 'session expired' });
        expect(later.result.current[0]).toBe(true);
        expect(setup('session expired').result.current[0]).toBe(true);
    });

    it('stays closed after the user closes it, for the same alert', () => {
        const { result, rerender } = setup('session expired');
        act(() => result.current[1](false));
        expect(result.current[0]).toBe(false);
        rerender({ k: 'session expired' });
        expect(result.current[0]).toBe(false);
    });

    it('opens again for a different alert', () => {
        const { result, rerender } = setup('session expired');
        act(() => result.current[1](false));
        rerender({ k: 'invalid TOTP' });
        expect(result.current[0]).toBe(true);
    });

    it('opens again when the same alert comes back after it had gone away', () => {
        const { result, rerender } = setup('session expired');
        act(() => result.current[1](false));
        rerender({ k: null });
        expect(result.current[0]).toBe(false);
        rerender({ k: 'session expired' });
        expect(result.current[0]).toBe(true);
    });

    it('does not close by itself when the alert goes away, and can be opened and closed by hand', () => {
        const { result, rerender } = setup('session expired');
        rerender({ k: null });
        expect(result.current[0]).toBe(true);
        act(() => result.current[1](false));
        act(() => result.current[1](true));
        expect(result.current[0]).toBe(true);
    });
});