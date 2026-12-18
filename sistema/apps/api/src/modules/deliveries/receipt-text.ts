// "celular · iOS · Safari · IP 189.12.34.x" for the protocol of the receipt.

const DEVICE = {
  mobile: 'celular',
  tablet: 'tablet',
  desktop: 'computador',
  unknown: null,
} as const;

export function summarizeDevice(e: {
  device: keyof typeof DEVICE;
  os: string | null;
  browser: string | null;
  ip: string | null;
}): string {
  return [DEVICE[e.device], e.os, e.browser, e.ip ? `IP ${e.ip}` : null]
    .filter(Boolean)
    .join(' · ');
}
