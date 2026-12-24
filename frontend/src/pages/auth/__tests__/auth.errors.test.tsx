import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AxiosError } from 'axios';

vi.mock('../../../api/client', () => ({ api: { post: vi.fn() } }));

import { api } from '../../../api/client';
import LoginPage from '../LoginPage';
import SignupPage from '../SignupPage';

const post = api.post as unknown as ReturnType<typeof vi.fn>;
const refused = (message: string) => new AxiosError('x', '400', undefined, undefined,
    { status: 400, statusText: '', headers: {}, config: {} as never, data: { message } });

beforeEach(() => {
    post.mockReset();
});

describe('LoginPage', () => {
    const open = () => render(<MemoryRouter><LoginPage /></MemoryRouter>);
    const submit = async () => {
        await userEvent.type(screen.getByPlaceholderText('you@example.com'), 'a@x.io');
        await userEvent.type(screen.getByPlaceholderText('••••••••'), 'pw123456');
        await userEvent.click(screen.getByRole('button', { name: /sign in/i }));
    };

    it('shows the message the server sent', async () => {
        post.mockImplementation(() => Promise.reject(refused('Invalid credentials')));
        open();
        await submit();
        expect(await screen.findByText('Invalid credentials')).toBeInTheDocument();
    });

    it('shows a plain message when there is no server message', async () => {
        post.mockImplementation(() => Promise.reject(new Error('network')));
        open();
        await submit();
        expect(await screen.findByText('Login failed')).toBeInTheDocument();
    });
});

describe('SignupPage', () => {
    const open = () => render(<MemoryRouter><SignupPage /></MemoryRouter>);
    const submit = async () => {
        await userEvent.type(screen.getByPlaceholderText('John Doe'), 'Asha');
        await userEvent.type(screen.getByPlaceholderText('you@example.com'), 'a@x.io');
        await userEvent.type(screen.getByPlaceholderText('8+ characters'), 'pw123456');
        await userEvent.click(screen.getByRole('button', { name: /create|sign up|register/i }));
    };

    it('shows the message the server sent', async () => {
        post.mockImplementation(() => Promise.reject(refused('Email already exists')));
        open();
        await submit();
        expect(await screen.findByText('Email already exists')).toBeInTheDocument();
    });

    it('shows a plain message when there is no server message', async () => {
        post.mockImplementation(() => Promise.reject(new Error('network')));
        open();
        await submit();
        expect(await screen.findByText('Signup failed')).toBeInTheDocument();
    });
});