let csrfToken = null;

const configuredApiBase = import.meta.env.VITE_API_BASE_URL?.trim();
const apiBaseURL = configuredApiBase
    ? configuredApiBase.replace(/\/+$/, '')
    : '/api/v1';

export const fetchCSRFToken = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
        const response = await fetch(`${apiBaseURL}/csrf/`, {
            method: 'GET',
            credentials: 'include',
            signal: controller.signal,
        });
        if (!response.ok) {
            throw new Error(`CSRF fetch failed: ${response.status}`);
        }
        const data = await response.json();
        csrfToken = data.csrfToken ?? null;
        return csrfToken;
    } finally {
        clearTimeout(timer);
    }

};

export const getCSRFToken = () => {
    return csrfToken;
};