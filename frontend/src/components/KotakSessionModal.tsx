import { useState, useEffect, useCallback } from 'react';
import { X, Key, AlertCircle, CheckCircle, Loader2, ChevronRight } from 'lucide-react';
import { api } from '../api/client';
import { errorMessage } from '../utils/errors';

type Step = 'totp' | 'mpin' | 'done';

interface KotakSessionModalProps {
    isOpen: boolean;
    onClose: () => void;
    onSessionActivated: () => void;
}

export default function KotakSessionModal({ isOpen, onClose, onSessionActivated }: KotakSessionModalProps) {
    const [step, setStep] = useState<Step>('totp');
    const [msg, setMsg] = useState('');
    const [err, setErr] = useState('');
    const [credentialsStored, setCredentialsStored] = useState(false);
    const [form, setForm] = useState({
        clientId: '',
        apiKey: '',
        apiSecret: '',
        mobileNumber: '',
        password: '',
        accessToken: '',
        totp: '',
    });
    const [mpin, setMpin] = useState('');
    const [isLoading, setIsLoading] = useState(false);

    const clear = () => setErr('');

    // Fetch stored credentials on modal open
    useEffect(() => {
        if (!isOpen) return;
        let mounted = true;
        api.get('/user/credentials')
            .then(r => r.data.data)
            .then((data: Record<string, string> | null) => {
                if (!mounted) return;
                if (data) {
                    setForm(f => ({ ...f, ...data }));
                    setCredentialsStored(true);
                }
            })
            .catch(() => {
                // ignore - user will need to enter credentials
            });
        return () => { mounted = false; };
    }, [isOpen]);

    // Reset the progress when the modal closes (typed credentials are kept, as before).
    // This is noticed while rendering instead of in an effect.
    const [wasOpen, setWasOpen] = useState(isOpen);
    if (isOpen !== wasOpen) {
        setWasOpen(isOpen);
        if (!isOpen) {
            setStep('totp');
            setMsg('');
            setErr('');
            setMpin('');
            setIsLoading(false);
        }
    }

    const handleSubmitTOTP = useCallback(async () => {
        clear();
        setIsLoading(true);
        try {
            // If credentials not stored on server, save them first
            if (!credentialsStored) {
                await api.post('/user/credentials', {
                    clientId: form.clientId,
                    apiKey: form.apiKey,
                    apiSecret: form.apiSecret,
                    mobileNumber: form.mobileNumber,
                    password: form.password,
                });
            }
            // Submit TOTP
            await api.post('/user/kotak/totp', {
                accessToken: form.accessToken,
                mobileNumber: form.mobileNumber,
                ucc: form.clientId,
                totp: form.totp,
            });
            setMsg('TOTP accepted. Now enter your MPIN.');
            setStep('mpin');
        } catch (e) {
            setErr(errorMessage(e, 'TOTP submission failed'));
        } finally {
            setIsLoading(false);
        }
    }, [form, credentialsStored]);

    const handleSubmitMPIN = useCallback(async () => {
        clear();
        setIsLoading(true);
        try {
            await api.post('/user/kotak/mpin', { mpin });
            setMsg('Session activated!');
            setStep('done');
            // Notify parent to refresh session status
            setTimeout(() => {
                onSessionActivated();
                onClose();
            }, 1000);
        } catch (e) {
            setErr(errorMessage(e, 'MPIN failed'));
        } finally {
            setIsLoading(false);
        }
    }, [mpin, onClose, onSessionActivated]);

    const renderInputField = (
        key: string,
        label: string,
        type: string,
        placeholder: string,
        value: string,
        onChange: (value: string) => void,
        maxLength?: number,
    ) => (
        <div key={key} className="space-y-1">
            <label className="label">{label}</label>
            <input
                type={type}
                className="input-base"
                placeholder={placeholder}
                maxLength={maxLength}
                value={value}
                onChange={e => onChange(e.target.value)}
                disabled={isLoading}
            />
        </div>
    );

    const credentialsFields = [
        { key: 'clientId', label: 'Client ID / UCC', type: 'text', ph: 'AB1234' },
        { key: 'apiKey', label: 'API access token (from NEO dashboard)', type: 'text', ph: 'Your access token' },
        { key: 'apiSecret', label: 'API secret (optional)', type: 'password', ph: '••••••' },
        { key: 'mobileNumber', label: 'Mobile (+91XXXXXXXXXX)', type: 'tel', ph: '+919999999999' },
        { key: 'password', label: 'Kotak password', type: 'password', ph: '••••••••' },
    ];

    const totpFields = [
        { key: 'accessToken', label: 'NEO dashboard access token', type: 'text', ph: 'Your access token' },
        { key: 'totp', label: 'TOTP (6 digits from Google Authenticator)', type: 'text', ph: '847291', maxLength: 6 },
    ];

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 animate-fade-in"
             onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="modal-title">
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-xl w-full max-w-md animate-slide-up"
                 onClick={e => e.stopPropagation()}>

                {/* Header */}
                <div className="flex items-center justify-between p-5 border-b border-gray-100 dark:border-gray-800">
                    <div className="flex items-center gap-3">
                        <Key className="w-6 h-6 text-brand-600 dark:text-brand-400" />
                        <h2 id="modal-title" className="text-lg font-semibold text-gray-900 dark:text-white">
                            Broker Session Expired
                        </h2>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-2 rounded-xl text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                        aria-label="Close modal"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Step indicator */}
                <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-800">
                    <div className="flex items-center gap-2">
                        {['TOTP', 'MPIN', 'Done'].map((label, i) => (
                            <div key={i} className="flex items-center gap-2 flex-1">
                                <div className={`w-6 h-6 rounded-full flex items-center justify-center
                                    text-xs font-semibold shrink-0 ${i < (step === 'done' ? 3 : step === 'mpin' ? 2 : 1) ? 'bg-emerald-500 text-white' :
                                        i === (step === 'done' ? 2 : step === 'mpin' ? 1 : 0) ? 'bg-brand-600 text-white' :
                                            'bg-gray-200 dark:bg-gray-700 text-gray-500 dark:text-gray-400'
                                    }`}>
                                    {i < (step === 'done' ? 3 : step === 'mpin' ? 2 : 1) ? '✓' : i + 1}
                                </div>
                                <span className={`text-xs ${i === (step === 'done' ? 2 : step === 'mpin' ? 1 : 0)
                                    ? 'text-gray-900 dark:text-white font-medium'
                                    : 'text-gray-400 dark:text-gray-500'
                                    }`}>{label}</span>
                                {i < 2 && <ChevronRight className="w-3 h-3 text-gray-300 dark:text-gray-600 shrink-0" />}
                            </div>
                        ))}
                    </div>
                </div>

                {/* Messages */}
                <div className="p-5 space-y-3">
                    {msg && (
                        <div className="flex items-center gap-2 p-3 rounded-xl
                                bg-emerald-50 dark:bg-emerald-900/20
                                border border-emerald-200 dark:border-emerald-800">
                            <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                            <p className="text-sm text-emerald-700 dark:text-emerald-400">{msg}</p>
                        </div>
                    )}
                    {err && (
                        <div className="flex items-center gap-2 p-3 rounded-xl
                                bg-red-50 dark:bg-red-900/20
                                border border-red-200 dark:border-red-800">
                            <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400" />
                            <p className="text-sm text-red-700 dark:text-red-400">{err}</p>
                            <button onClick={clear} className="ml-auto text-red-400 hover:text-red-600 text-xs">
                                Dismiss
                            </button>
                        </div>
                    )}

                    {/* Step: TOTP */}
                    {step === 'totp' && (
                        <div className="space-y-4">
                            <div>
                                <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-2">
                                    Step 1 — TOTP Authentication
                                </h3>
                                <p className="text-xs text-gray-500 dark:text-gray-400">
                                    Enter your broker credentials and the 6-digit TOTP from Google Authenticator.
                                </p>
                            </div>

                            {credentialsStored ? (
                                <div className="space-y-2 p-3 rounded-xl bg-gray-50 dark:bg-gray-800">
                                    <p className="text-sm text-gray-700 dark:text-gray-300">
                                        Using stored credentials for <strong>{form.clientId}</strong>
                                    </p>
                                    <p className="text-sm text-gray-500 dark:text-gray-400">
                                        Mobile: {form.mobileNumber.length ?
                                            `${form.mobileNumber.slice(0, 6)}••••${form.mobileNumber.slice(-2)}` : 'N/A'}
                                    </p>
                                    <button className="btn-secondary text-sm" onClick={() => setCredentialsStored(false)}>
                                        Use different credentials
                                    </button>
                                </div>
                            ) : (
                                credentialsFields.map(({ key, label, type, ph }) => renderInputField(
                                    key, label, type, ph, form[key as keyof typeof form],
                                    value => setForm(f => ({ ...f, [key]: value }))
                                ))
                            )}

                            {totpFields.map(({ key, label, type, ph, maxLength }) => renderInputField(
                                key, label, type, ph, form[key as keyof typeof form],
                                value => setForm(f => ({ ...f, [key]: value })),
                                maxLength
                            ))}

                            <button
                                className="btn-primary w-full"
                                disabled={isLoading}
                                onClick={handleSubmitTOTP}
                            >
                                {isLoading ? (
                                    <>
                                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                        Submitting…
                                    </>
                                ) : credentialsStored ? (
                                    'Submit TOTP'
                                ) : (
                                    'Submit credentials & TOTP'
                                )}
                            </button>
                        </div>
                    )}

                    {/* Step: MPIN */}
                    {step === 'mpin' && (
                        <div className="space-y-4">
                            <div>
                                <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-2">
                                    Step 2 — MPIN Validation
                                </h3>
                                <p className="text-xs text-gray-500 dark:text-gray-400">
                                    Enter your 6-digit Kotak MPIN to activate the trading session.
                                </p>
                            </div>
                            <div className="space-y-1">
                                <label className="label">MPIN (6 digits)</label>
                                <input
                                    type="password"
                                    className="input-base tracking-widest text-lg"
                                    placeholder="••••••"
                                    maxLength={6}
                                    value={mpin}
                                    onChange={e => setMpin(e.target.value)}
                                    disabled={isLoading}
                                    autoFocus
                                />
                            </div>
                            <div className="flex gap-3">
                                <button className="btn-secondary flex-1" onClick={() => setStep('totp')}>Back</button>
                                <button
                                    className="btn-primary flex-1"
                                    disabled={isLoading || mpin.length !== 6}
                                    onClick={handleSubmitMPIN}
                                >
                                    {isLoading ? (
                                        <>
                                            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                            Activating…
                                        </>
                                    ) : (
                                        'Activate session'
                                    )}
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Done */}
                    {step === 'done' && (
                        <div className="text-center py-4">
                            <CheckCircle className="w-12 h-12 text-emerald-500 mx-auto mb-4" />
                            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
                                Session Active!
                            </h3>
                            <p className="text-sm text-gray-500 dark:text-gray-400">
                                Your Kotak Neo trading session is now active.
                            </p>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}