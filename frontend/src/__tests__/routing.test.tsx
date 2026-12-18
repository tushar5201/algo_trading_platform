import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from '../App';
import { useAuthStore } from '../store/authStore';

// Pages are stubbed: these tests are about who may open which route, not about page content.
vi.mock('../pages/auth/LoginPage.tsx', () => ({ default: () => <p>login page</p> }));
vi.mock('../pages/auth/SignupPage.tsx', () => ({ default: () => <p>signup page</p> }));
vi.mock('../pages/user/DashboardPage.tsx', () => ({ default: () => <p>user dashboard</p> }));
vi.mock('../pages/user/CredentialsPage.tsx', () => ({ default: () => <p>credentials page</p> }));
vi.mock('../pages/user/TradesPage.tsx', () => ({ default: () => <p>trades page</p> }));
vi.mock('../pages/admin/AdminDashboard.tsx', () => ({ default: () => <p>admin dashboard</p> }));
vi.mock('../pages/admin/UserPage.tsx', () => ({ default: () => <p>admin users</p> }));
vi.mock('../pages/admin/StrategyPage.tsx', () => ({ default: () => <p>admin strategies</p> }));
vi.mock('../features/chat/ChatRoute.tsx', () => ({ default: () => <p>chat page</p> }));

const base = { id: 'u1', name: 'Asha', email: 'a@x.io', status: 'APPROVED' as const, autoTrading: false, assignedStrategies: [] };

function open(path: string, role: 'user' | 'admin' | null) {
    useAuthStore.setState(role
        ? { token: 't', user: { ...base, role } }
        : { token: null, user: null });
    return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
}

afterEach(() => {
    cleanup();
    useAuthStore.setState({ token: null, user: null });
});

describe('who may open /chat', () => {
    it('a user can', () => {
        open('/chat', 'user');
        expect(screen.getByText('chat page')).toBeTruthy();
    });

    it('an admin can', () => {
        open('/chat', 'admin');
        expect(screen.getByText('chat page')).toBeTruthy();
    });

    it('a signed-out visitor is sent to login', () => {
        open('/chat', null);
        expect(screen.getByText('login page')).toBeTruthy();
        expect(screen.queryByText('chat page')).toBeNull();
    });
});

describe('Assistant menu item', () => {
    it('is in the user sidebar', () => {
        open('/', 'user');
        const nav = screen.getByRole('navigation');
        expect(within(nav).getByRole('link', { name: 'Assistant' }).getAttribute('href')).toBe('/chat');
    });

    it('is in the admin sidebar', () => {
        open('/admin', 'admin');
        const nav = screen.getByRole('navigation');
        expect(within(nav).getByRole('link', { name: 'Assistant' }).getAttribute('href')).toBe('/chat');
    });
});

describe('role separation is unchanged', () => {
    it('a user cannot open an admin page', () => {
        open('/admin', 'user');
        expect(screen.getByText('user dashboard')).toBeTruthy();
        expect(screen.queryByText('admin dashboard')).toBeNull();
    });

    it('an admin cannot open a user page', () => {
        open('/trades', 'admin');
        expect(screen.getByText('admin dashboard')).toBeTruthy();
        expect(screen.queryByText('trades page')).toBeNull();
    });
});
