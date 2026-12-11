declare module '@/utils/csrf' {
  export function fetchCSRFToken(): Promise<string | null>;
  export function getCSRFToken(): string | null;
}