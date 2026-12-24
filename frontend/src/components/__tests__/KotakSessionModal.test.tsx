import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../api/client', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

import { api } from '../../api/client';
import KotakSessionModal from '../KotakSessionModal';

const stored = { clientId: 'C1', apiKey: 'k', apiSecret: 's', mobileNumber: '9999999999', password: 'p', accessToken: 'AT' };
const get = api.get as unknown as ReturnType<typeof vi.fn>;
const post = api.post as unknown as ReturnType<typeof vi.fn>;

const modal = (isOpen: boolean) => (
    <KotakSessionModal isOpen={isOpen} onClose={() => {}} onSessionActivated={() => {}} />
);

beforeEach(() => {
    get.mockReset();
    post.mockReset();
    get.mockResolvedValue({ data: { data: stored } });
    post.mockResolvedValue({ data: {} });
});

describe('KotakSessionModal', () => {
    it('moves from the TOTP step to the MPIN step', async () => {
        render(modal(true));
        await userEvent.click(await screen.findByRole('button', { name: 'Submit TOTP' }));
        expect(await screen.findByText(/Step 2/)).toBeInTheDocument();
        expect(post).toHaveBeenCalledWith('/user/kotak/totp', expect.objectContaining({ ucc: 'C1' }));
    });

    it('starts again at the TOTP step after it was closed and opened again', async () => {
        const { rerender } = render(modal(true));
        await userEvent.click(await screen.findByRole('button', { name: 'Submit TOTP' }));
        expect(await screen.findByText(/Step 2/)).toBeInTheDocument();

        rerender(modal(false));
        expect(screen.queryByRole('dialog')).toBeNull();
        rerender(modal(true));
        expect(await screen.findByText(/Step 1/)).toBeInTheDocument();
        expect(screen.queryByText(/Step 2/)).toBeNull();
    });

    it('shows the server message when the TOTP is refused, and a fallback when there is none', async () => {
        const { AxiosError } = await import('axios');
        post.mockRejectedValueOnce(new AxiosError('x', '400', undefined, undefined,
            { status: 400, statusText: '', headers: {}, config: {} as never, data: { message: 'Invalid TOTP' } }));
        render(modal(true));
        await userEvent.click(await screen.findByRole('button', { name: 'Submit TOTP' }));
        expect(await screen.findByText('Invalid TOTP')).toBeInTheDocument();

        post.mockRejectedValueOnce(new Error('network'));
        await userEvent.click(screen.getByRole('button', { name: 'Submit TOTP' }));
        expect(await screen.findByText('TOTP submission failed')).toBeInTheDocument();
    });
});