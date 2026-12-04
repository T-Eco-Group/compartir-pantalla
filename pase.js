// Pase de llamada: JWT HS256 que emite el panel de T-Eco (teco-admin) y que dice quién entra y a
// qué sala. Solo se VERIFICA aquí (HMAC con node:crypto, sin dependencias). Reclamaciones:
//   nombre (nombre de TecoAcademy), sala, sub (id en TecoAcademy), iat y exp (segundos Unix).
// El secreto es TECO_CALL_SECRETO (≥ 32 caracteres); sin él, ningún pase se acepta.
const crypto = require('node:crypto');

const SECRETO_MIN = 32;
const NOMBRE_MAX = 40; // el mismo tope que el servidor le pone a los nombres (uno más largo se recorta)
const ADELANTO_MAX_S = 60; // reloj adelantado que se tolera en iat
const VIGENCIA_MAX_S = 24 * 3600; // el panel emite 4 h; más de un día no es un pase de clase
const SEGMENTO = /^[A-Za-z0-9_-]+$/;

const rechazo = (motivo) => ({ ok: false, motivo });
const esTexto = (x) => typeof x === 'string' && x.trim() !== '';
const esObjeto = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

function leerJson(segmento) {
  try { return JSON.parse(Buffer.from(segmento, 'base64url').toString('utf8')); } catch { return undefined; }
}

// Devuelve { ok: true, pase: { nombre, sala, sub, iat, exp } } o { ok: false, motivo }.
// `motivo` es solo para el registro del servidor: al cliente se le dice siempre "pase-invalido".
function verificar(token, { secreto, ahora = Math.floor(Date.now() / 1000) } = {}) {
  if (typeof secreto !== 'string' || secreto.length < SECRETO_MIN) return rechazo('sin-secreto');
  if (typeof token !== 'string') return rechazo('formato');
  const partes = token.split('.');
  if (partes.length !== 3 || !partes.every((p) => SEGMENTO.test(p))) return rechazo('formato');
  const [encabezado, cuerpo, firma] = partes;

  const cabecera = leerJson(encabezado);
  if (!esObjeto(cabecera) || cabecera.alg !== 'HS256') return rechazo('alg');

  // La firma se comprueba ANTES de mirar el contenido, y en tiempo constante.
  const esperada = crypto.createHmac('sha256', secreto).update(`${encabezado}.${cuerpo}`).digest();
  const recibida = Buffer.from(firma, 'base64url');
  if (recibida.length !== esperada.length || !crypto.timingSafeEqual(recibida, esperada)) return rechazo('firma');

  const c = leerJson(cuerpo);
  if (!esObjeto(c)) return rechazo('reclamaciones');
  const { nombre, sala, sub, iat, exp } = c;
  if (!esTexto(nombre) || !esTexto(sala) || !esTexto(sub)) return rechazo('reclamaciones');
  if (!Number.isFinite(iat) || !Number.isFinite(exp)) return rechazo('reclamaciones');

  if (iat > ahora + ADELANTO_MAX_S) return rechazo('iat');
  if (exp <= iat || exp - iat > VIGENCIA_MAX_S) return rechazo('vigencia');
  if (exp <= ahora) return rechazo('vencido');
  return { ok: true, pase: { nombre: nombre.slice(0, NOMBRE_MAX), sala, sub, iat, exp } };
}

module.exports = { verificar };
