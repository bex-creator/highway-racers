import type { GraphicsQuality } from './types';

const PROFILE_KEY = 'apexgt_profile_v1';

function isQuality(v: unknown): v is GraphicsQuality {
  return v === 'high' || v === 'medium' || v === 'low';
}

/**
 * Picks a sensible starting graphics quality:
 *  1. ?gfx=low|medium|high in the URL wins.
 *  2. A previously chosen quality (saved with the driver profile) is restored.
 *  3. Software renderers / very weak hardware start in LOW, mobile & light laptops in MEDIUM.
 */
export function detectDefaultGraphics(): GraphicsQuality {
  try {
    const param = new URLSearchParams(window.location.search).get('gfx');
    if (isQuality(param)) return param;
  } catch {
    // ignore malformed URLs
  }

  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { graphics?: unknown };
      if (isQuality(parsed.graphics)) return parsed.graphics;
    }
  } catch {
    // ignore storage errors
  }

  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl2') || canvas.getContext('webgl')) as
      | WebGLRenderingContext
      | WebGL2RenderingContext
      | null;
    let rendererName = '';
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        rendererName = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '');
      }
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i.test(rendererName)) {
      return 'low';
    }
    const cores = navigator.hardwareConcurrency ?? 8;
    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
    const isMobile = /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent);
    if (cores <= 2 || mem <= 2) return 'low';
    if (cores <= 4 || mem <= 4 || isMobile) return 'medium';
  } catch {
    // ignore detection failures
  }

  return 'high';
}

export function detectDefaultDamage(): boolean {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { damage?: unknown };
      if (typeof parsed.damage === 'boolean') return parsed.damage;
    }
  } catch {
    // ignore storage errors
  }
  return true;
}

export function detectDefaultCameraShake(): boolean {
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { cameraShake?: unknown };
      return parsed.cameraShake === true;
    }
  } catch {
    // Stable camera is the safe default if settings cannot be read.
  }
  return false;
}
