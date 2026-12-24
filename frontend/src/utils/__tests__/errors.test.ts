import { describe, expect, it } from 'vitest';
import { AxiosError } from 'axios';
import { errorMessage } from '../errors';

const failed = (status: number, data: unknown) =>
    new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined,
        { status, statusText: '', headers: {}, config: {} as never, data });

describe('errorMessage', () => {
    it('gives the message the server sent', () => {
        expect(errorMessage(failed(400, { message: 'Email already exists' }), 'Signup failed'))
            .toBe('Email already exists');
    });

    it('gives the fallback when the server sent no usable message', () => {
        expect(errorMessage(failed(500, {}), 'Signup failed')).toBe('Signup failed');
        expect(errorMessage(failed(500, { message: '' }), 'Signup failed')).toBe('Signup failed');
        expect(errorMessage(failed(500, { message: { nested: true } }), 'Signup failed')).toBe('Signup failed');
        expect(errorMessage(failed(502, 'Bad gateway'), 'Signup failed')).toBe('Signup failed');
    });

    it('gives the fallback for a network error and for anything that is not an axios error', () => {
        expect(errorMessage(new AxiosError('Network Error'), 'Login failed')).toBe('Login failed');
        expect(errorMessage(new TypeError('boom'), 'Login failed')).toBe('Login failed');
        expect(errorMessage('text', 'Login failed')).toBe('Login failed');
        expect(errorMessage(null, 'Login failed')).toBe('Login failed');
        expect(errorMessage({ response: { data: { message: 'spoofed' } } }, 'Login failed')).toBe('Login failed');
    });
});