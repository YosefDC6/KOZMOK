// envia.js — guías de envío con Envia.com (un API para DHL, FedEx, Estafeta,
// Redpack, Paquetexpress, UPS...). Sin dependencias: usa fetch de Node 18+.
//
// Por defecto usa el SANDBOX de Envia: las guías son de prueba, no se cobran
// y la paquetería no las recoge. Para el modo real hacen falta
// ENVIA_MODO=live y ENVIA_PERMITIR_REAL=1 (con una sola, se queda en sandbox).
//
// .env:
//   ENVIA_TOKEN=...                  (token de tu cuenta: Desarrolladores → Acceso de API)
//   ENVIA_PAQUETERIAS=dhl,paquetexpress   (las paqueterías aliadas de Kozmok)
//   ENVIA_ORIGEN_*                   (dirección de donde salen los paquetes)
//   ENVIA_PAQUETE_*                  (caja que se propone por defecto)
require('./env.js');

const real = process.env.ENVIA_MODO === 'live' && process.env.ENVIA_PERMITIR_REAL === '1';
const leer = (k, def = '') => String(process.env[k] == null ? def : process.env[k]).trim();
const numero = (k, def) => { const n = Number(leer(k, def)); return Number.isFinite(n) && n > 0 ? n : def; };

// Estados de México con la clave de 2 letras que pide Envia (nunca el nombre).
const ESTADOS = [
    ['AG', 'Aguascalientes'], ['BC', 'Baja California'], ['BS', 'Baja California Sur'], ['CM', 'Campeche'],
    ['CS', 'Chiapas'], ['CH', 'Chihuahua'], ['CX', 'Ciudad de México'], ['CO', 'Coahuila'], ['CL', 'Colima'],
    ['DG', 'Durango'], ['GT', 'Guanajuato'], ['GR', 'Guerrero'], ['HG', 'Hidalgo'], ['JA', 'Jalisco'],
    ['MI', 'Michoacán'], ['MO', 'Morelos'], ['EM', 'Estado de México'], ['NA', 'Nayarit'], ['NL', 'Nuevo León'],
    ['OA', 'Oaxaca'], ['PU', 'Puebla'], ['QT', 'Querétaro'], ['QR', 'Quintana Roo'], ['SL', 'San Luis Potosí'],
    ['SI', 'Sinaloa'], ['SO', 'Sonora'], ['TB', 'Tabasco'], ['TM', 'Tamaulipas'], ['TL', 'Tlaxcala'],
    ['VE', 'Veracruz'], ['YU', 'Yucatán'], ['ZA', 'Zacatecas'],
].map(([codigo, nombre]) => ({ codigo, nombre }));
const plano = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
// Nombres largos, abreviaturas comunes y claves ISO de 3 letras.
const ALIAS_ESTADO = { df: 'CX', cdmx: 'CX', distritofederal: 'CX', ciudaddemexico: 'CX', mexico: 'EM', edomex: 'EM', estadodemexico: 'EM',
    edodemexico: 'EM', edomexico: 'EM', coahuiladezaragoza: 'CO', michoacandeocampo: 'MI', veracruzdeignaciodelallave: 'VE', queretarodearteaga: 'QT' };
`AG:ags,agu|BC:bcn|BS:bcs|CM:camp,cam|CS:chis,chp|CH:chih,chh|CX:cmx|CO:coah,coa|CL:col|DG:dgo,dur|GT:gto,gua|GR:gro|HG:hgo,hid|JA:jal|MI:mich,mic|
MO:mor|EM:mex,edomex|NA:nay|NL:nle|OA:oax|PU:pue|QT:qro,que|QR:qroo,roo|SL:slp|SI:sin|SO:son|TB:tab|TM:tamps,tam|TL:tlax,tla|VE:ver|YU:yuc|ZA:zac`
    .split('|').forEach((par) => { const [cod, abrevs] = par.trim().split(':'); abrevs.split(',').forEach((a) => { if (!ALIAS_ESTADO[a]) ALIAS_ESTADO[a] = cod; }); });
// Clave de 2 letras a partir de la clave o del nombre ("Jalisco", "jal", "CDMX"...).
function codigoEstado(texto) {
    const t = String(texto || '').trim();
    if (!t) return '';
    const may = t.toUpperCase();
    if (ESTADOS.some((e) => e.codigo === may)) return may;
    const p = plano(t);
    if (ALIAS_ESTADO[p]) return ALIAS_ESTADO[p];
    const e = ESTADOS.find((x) => plano(x.nombre) === p) || ESTADOS.find((x) => p.length >= 4 && plano(x.nombre).startsWith(p));
    return e ? e.codigo : '';
}

const CFG = {
    token: leer('ENVIA_TOKEN'),
    modo: real ? 'live' : 'sandbox',
    base: real ? 'https://api.envia.com' : (process.env.ENVIA_API_PRUEBAS || 'https://api-test.envia.com'),   // _PRUEBAS: solo pruebas automáticas
    geocodes: process.env.ENVIA_GEOCODES_PRUEBAS || 'https://geocodes.envia.com',
    paqueterias: leer('ENVIA_PAQUETERIAS', 'dhl,paquetexpress')
        .split(',').map((s) => s.trim().toLowerCase()).filter((s) => /^[a-z0-9_-]{2,30}$/.test(s)),
    formato: leer('ENVIA_ETIQUETA_TAMANO', 'STOCK_4X6'),
    origen: {
        name: leer('ENVIA_ORIGEN_NOMBRE', leer('EMPRESA_NOMBRE', 'Kozmok')),
        company: leer('ENVIA_ORIGEN_EMPRESA', leer('EMPRESA_NOMBRE', 'Kozmok')),
        email: leer('ENVIA_ORIGEN_CORREO', leer('SMTP_USUARIO')),
        phone: leer('ENVIA_ORIGEN_TELEFONO'),
        street: leer('ENVIA_ORIGEN_CALLE'),
        number: leer('ENVIA_ORIGEN_NUMERO'),
        district: leer('ENVIA_ORIGEN_COLONIA'),
        city: leer('ENVIA_ORIGEN_CIUDAD'),
        state: codigoEstado(leer('ENVIA_ORIGEN_ESTADO')),
        postalCode: leer('ENVIA_ORIGEN_CP'),
        country: 'MX',
    },
    paquete: {
        peso: numero('ENVIA_PAQUETE_PESO_KG', 2),
        largo: numero('ENVIA_PAQUETE_LARGO_CM', 40),
        ancho: numero('ENVIA_PAQUETE_ANCHO_CM', 30),
        alto: numero('ENVIA_PAQUETE_ALTO_CM', 20),
    },
};

// Lo que falta en el .env para generar guías (vacío = todo listo).
function faltantes() {
    const f = [];
    if (!CFG.token) f.push('ENVIA_TOKEN');
    const o = CFG.origen;
    if (!o.phone) f.push('ENVIA_ORIGEN_TELEFONO');
    if (!o.street) f.push('ENVIA_ORIGEN_CALLE');
    if (!o.number) f.push('ENVIA_ORIGEN_NUMERO');
    if (!o.city) f.push('ENVIA_ORIGEN_CIUDAD');
    if (!o.state) f.push('ENVIA_ORIGEN_ESTADO');
    if (!/^\d{5}$/.test(o.postalCode)) f.push('ENVIA_ORIGEN_CP');
    if (!CFG.paqueterias.length) f.push('ENVIA_PAQUETERIAS');
    return f;
}
const configurado = () => faltantes().length === 0;

function errorEnvia(mensaje, detalle, status) {
    const e = new Error(mensaje);
    e.envia = detalle || null;
    e.status = status || 502;
    e.publico = true;
    return e;
}

// Envia responde muchos errores con HTTP 200 y { meta: 'error', error: {...} }.
function explicar(d) {
    if (!d || typeof d !== 'object') return '';
    const e = d.error && typeof d.error === 'object' ? d.error : d;
    const partes = [e.message, e.description, typeof d.error === 'string' ? d.error : null, d.message]
        .filter((x) => typeof x === 'string' && x.trim());
    return [...new Set(partes)].join(' · ').replace(/\s+/g, ' ').trim().slice(0, 300);
}
const esError = (d) => !d || d.meta === 'error' || (d.error && !d.data);

async function llamar(ruta, cuerpo, { base = CFG.base, metodo = 'POST', timeout = 30000 } = {}) {
    let r;
    try {
        r = await fetch(base + ruta, {
            method: metodo,
            headers: { Authorization: `Bearer ${CFG.token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: cuerpo ? JSON.stringify(cuerpo) : undefined,
            signal: AbortSignal.timeout(timeout),
        });
    } catch (e) {
        throw errorEnvia('No hubo conexión con Envia.com; revisa el internet del servidor e inténtalo de nuevo', { causa: e.message }, 504);
    }
    const txt = await r.text();
    let datos = {};
    try { datos = txt ? JSON.parse(txt) : {}; } catch { datos = { message: txt.slice(0, 300) }; }
    if (r.status === 401 || r.status === 403) {
        throw errorEnvia(`Envia.com rechazó el token: revisa ENVIA_TOKEN en el .env (el de ${CFG.modo === 'live' ? 'producción' : 'sandbox'})`, datos, 502);
    }
    return { ok: r.ok && !esError(datos), status: r.status, datos };
}

const texto = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const soloDigitos = (v) => String(v || '').replace(/\D/g, '');
// Teléfono de 10 dígitos de México (se quitan lada +52 y espacios).
function telefono(v) {
    let d = soloDigitos(v);
    if (d.length === 12 && d.startsWith('52')) d = d.slice(2);
    if (d.length === 13 && d.startsWith('521')) d = d.slice(3);
    return d;
}

// Datos del destino que pide la guía y todavía faltan: [{ campo, texto }].
function faltaDestino(d = {}) {
    const f = [];
    const pide = (campo, ok, texto2) => { if (!ok) f.push({ campo, texto: texto2 }); };
    pide('nombre', texto(d.nombre, 80).length >= 3, 'el nombre de quien recibe');
    pide('telefono', telefono(d.telefono).length === 10, 'un teléfono de 10 dígitos');
    pide('calle', texto(d.calle, 120).length >= 3, 'la calle');
    pide('numero', !!texto(d.numero, 20), 'el número exterior');
    pide('colonia', texto(d.colonia, 100).length >= 2, 'la colonia');
    pide('ciudad', texto(d.ciudad, 80).length >= 2, 'la ciudad o municipio');
    pide('estado', !!codigoEstado(d.estado), 'el estado');
    pide('cp', /^\d{5}$/.test(soloDigitos(d.cp)), 'el código postal (5 dígitos)');
    return f;
}

// Valida y arma la dirección de destino en el formato de Envia.
// soloCotizar: para dar precios basta con CP, ciudad y estado (el precio no
// depende de la calle); lo demás se completa con datos genéricos.
function destinoEnvia(d = {}, { soloCotizar = false } = {}) {
    if (soloCotizar) {
        d = { nombre: 'Cliente', telefono: CFG.origen.phone, calle: 'Domicilio conocido', numero: 'S/N', colonia: 'Centro',
            ...Object.fromEntries(Object.entries(d).filter(([, v]) => v != null && String(v).trim() !== '')) };
        if (telefono(d.telefono).length !== 10) d.telefono = CFG.origen.phone;
    }
    const dest = {
        name: texto(d.nombre, 80),
        email: texto(d.correo, 120) || undefined,
        phone: telefono(d.telefono),
        street: texto(d.calle, 120),
        number: texto(d.numero, 20),
        district: texto(d.colonia, 100),
        city: texto(d.ciudad, 80),
        state: codigoEstado(d.estado),
        postalCode: soloDigitos(d.cp).slice(0, 5),
        country: 'MX',
        reference: texto(d.referencias, 120) || undefined,
    };
    const falta = faltaDestino(d);
    if (falta.length) throw errorEnvia(`Falta ${falta.map((x) => x.texto).join(', ')} del destino`, null, 400);
    return dest;
}

// Una caja o varias (pedidos pesados): el valor declarado se reparte entre ellas.
function paquetesEnvia(paquete, contenido, valor) {
    const cajas = Array.isArray(paquete) ? paquete : [paquete || {}];
    return cajas.map((c) => paqueteEnvia(c || {}, contenido, Number(valor) / cajas.length));
}
function paqueteEnvia(p = {}, contenido, valor) {
    const n = (v, def, max) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.min(x, max) : def; };
    return {
        type: 'box',
        content: texto(contenido || 'Equipo de cómputo', 60),
        amount: 1,
        declaredValue: Math.round(n(valor, 0, 1e7) * 100) / 100,
        weight: Math.round(n(p.peso, CFG.paquete.peso, 70) * 100) / 100,
        weightUnit: 'KG',
        lengthUnit: 'CM',
        dimensions: {
            length: Math.round(n(p.largo, CFG.paquete.largo, 300)),
            width: Math.round(n(p.ancho, CFG.paquete.ancho, 300)),
            height: Math.round(n(p.alto, CFG.paquete.alto, 300)),
        },
    };
}

const origenEnvia = () => ({ ...CFG.origen, phone: telefono(CFG.origen.phone), email: CFG.origen.email || undefined, district: CFG.origen.district || undefined });
const precio = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : null; };

// "Ocurre" = en sucursal. En nombres como "Domicilio - ocurre" lo de
// después del guion es el destino: ahí el cliente recoge en sucursal; en
// "Ocurre - domicilio" la tienda deja el paquete en sucursal y llega a casa.
function esSucursal(nombre) {
    const t = String(nombre || '').toLowerCase();
    if (!/ocurre|sucursal|branch/.test(t)) return false;
    const partes = t.split(/\s+-\s+/);
    return /ocurre|sucursal|branch/.test(partes[partes.length - 1]);
}

// Servicios "ocurre" en origen o destino: al generar la guía la paquetería
// pide la clave de la sucursal ("Origin branch code is required..."). Kozmok
// recoge y entrega a domicilio, así que esos servicios no se ofrecen.
const usaSucursal = (nombre) => /ocurre|sucursal|branch/i.test(String(nombre || ''));

// Cotiza con todas las paqueterías de ENVIA_PAQUETERIAS a la vez (Envia
// acepta una por consulta). Devuelve { opciones: [...], errores: [...] }
// con las opciones de la más barata a la más cara.
async function cotizar({ destino, paquete, contenido, valor, soloCotizar = false }) {
    const body = { origin: origenEnvia(), destination: destinoEnvia(destino, { soloCotizar }), packages: paquetesEnvia(paquete, contenido, valor) };
    const resultados = await Promise.allSettled(CFG.paqueterias.map(async (carrier) => {
        const { ok, datos } = await llamar('/ship/rate/', { ...body, shipment: { type: 1, carrier } });
        if (!ok) throw errorEnvia(explicar(datos) || 'sin servicio para esta ruta', datos, 400);
        return [].concat(datos.data || []).map((o) => ({
            carrier: String(o.carrier || carrier).toLowerCase(),
            servicio: String(o.service || ''),
            descripcion: texto(o.serviceDescription || o.service, 120),
            entrega: texto(o.deliveryEstimate, 80),
            fecha_entrega: o.deliveryDate && o.deliveryDate.date ? texto(o.deliveryDate.date, 20) : null,
            precio: precio(o.totalPrice),
            moneda: texto(o.currency || 'MXN', 5),
            sucursal: esSucursal(o.serviceDescription || o.service),
            con_sucursal: usaSucursal(o.serviceDescription || o.service),
        })).filter((o) => o.servicio && o.precio != null && !o.con_sucursal);
    }));
    const opciones = [];
    const errores = [];
    resultados.forEach((r, i) => {
        if (r.status === 'fulfilled') opciones.push(...r.value);
        else if (r.reason && r.reason.status === 502 && /token/.test(r.reason.message)) throw r.reason;
        else errores.push({ carrier: CFG.paqueterias[i], motivo: (r.reason && r.reason.message) || 'sin respuesta' });
    });
    opciones.sort((a, b) => a.precio - b.precio);
    return { opciones, errores };
}

// Genera la guía. Devuelve { carrier, servicio, guia, guias, rastreo_url, etiqueta_url, precio, moneda }.
// guias: todos los números cuando van varias cajas (algunas paqueterías dan
// uno por caja y otras el mismo para todas); guia es el principal.
// yaElegida: el cliente la eligió al comprar, aunque hoy ya no sea aliada.
async function generar({ destino, paquete, contenido, valor, carrier, servicio, referencia, yaElegida = false }) {
    const c = String(carrier || '').toLowerCase();
    if (!yaElegida && !CFG.paqueterias.includes(c)) throw errorEnvia('Elige una de las paqueterías cotizadas', null, 400);
    if (!servicio) throw errorEnvia('Elige el servicio de envío', null, 400);
    const { ok, status, datos } = await llamar('/ship/generate/', {
        origin: origenEnvia(),
        destination: destinoEnvia(destino),
        packages: paquetesEnvia(paquete, contenido, valor),
        shipment: { type: 1, carrier: c, service: String(servicio).slice(0, 60) },
        settings: { printFormat: 'PDF', printSize: CFG.formato, currency: 'MXN', comments: texto(referencia, 60) || undefined },
    }, { timeout: 45000 });
    const g = ok ? [].concat(datos.data || [])[0] : null;
    if (!g || !g.trackingNumber) {
        let motivo = explicar(datos);
        if (/branch code/i.test(motivo)) motivo = 'ese servicio entrega o recoge en sucursal y pide la clave de la sucursal; elige un servicio a domicilio';
        throw errorEnvia(`La paquetería no generó la guía${motivo ? ': ' + motivo : ''}`, datos, status >= 500 ? 502 : 400);
    }
    const limpia = (v) => String(v || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 50);
    return {
        guias: [...new Set([g, ...[].concat(datos.data || []), ...[].concat(g.packages || [])].map((x) => limpia(x && x.trackingNumber)).filter(Boolean))],
        carrier: String(g.carrier || c).toLowerCase(),
        servicio: String(g.service || servicio),
        guia: limpia(g.trackingNumber),
        // La página de rastreo del sandbox (test.envia.com) no abre: en pruebas
        // el recorrido se ve dentro de Kozmok.
        rastreo_url: CFG.modo === 'live' && /^https:\/\//.test(g.trackUrl || '') ? g.trackUrl : null,
        etiqueta_url: /^https:\/\//.test(g.label || '') ? g.label : null,
        precio: precio(g.totalPrice),
        moneda: texto(g.currency || 'MXN', 5),
    };
}

// Clase del estado que da la paquetería (en inglés o español). El orden
// importa: "Out for Delivery", "Delivery attempt" o "Return delivered" traen
// la palabra "deliver" y NO son una entrega.
function claseEstado(estado) {
    const t = String(estado || '').trim().toLowerCase();
    if (!t) return null;
    if (/cancel|void/.test(t)) return 'cancelada';
    if (/return|devuel|devoluci|regres/.test(t)) return 'regresa';
    if (/undeliver|not.?deliver|no.?(fue.?)?entregad|fail|attempt|intento|exception|excepci|incid|delay|retras|problem|lost|extrav|perdid|damag|dañ|held|hold|detenid/.test(t)) return 'incidencia';
    if (/out.?for|reparto|ruta de entrega/.test(t)) return 'reparto';
    if (/^(delivered|entregad[oa])(?![a-z])/.test(t)) return 'entregado';
    if (/transit|shipped|picked|pick.?up|recolect|camino|tránsito|transito/.test(t)) return 'camino';
    if (/created|cread[oa]|pending|label|information|informacion|información/.test(t)) return 'creada';
    return null;
}

// Estado y recorrido de una o varias guías.
// Devuelve un mapa guia → { estado, entrega_estimada, enviado, entregado, rastreo_url, eventos: [{ fecha, evento, lugar, descripcion }] }
async function rastrear(guias) {
    const todas = [...new Set([].concat(guias).filter(Boolean).map(String))];
    if (todas.length > 20) {   // de 20 en 20
        const mapa = {};
        for (let i = 0; i < todas.length; i += 20) Object.assign(mapa, await rastrear(todas.slice(i, i + 20)));
        return mapa;
    }
    const lista = todas;
    if (!lista.length) return {};
    const { ok, datos } = await llamar('/ship/generaltrack/', { trackingNumbers: lista });
    if (!ok) throw errorEnvia(`No se pudo consultar el rastreo${explicar(datos) ? ': ' + explicar(datos) : ''}`, datos, 502);
    const mapa = {};
    for (const t of [].concat(datos.data || [])) {
        if (!t || !t.trackingNumber) continue;
        const eventos = [].concat(t.eventHistory || []).map((e) => ({
            fecha: texto(e.date, 30) || null,
            evento: texto(e.event || e.description, 150),
            lugar: texto(e.location, 120),
            descripcion: e.event && e.description && e.description !== e.event ? texto(e.description, 200) : '',
        })).filter((e) => e.evento)
            .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
        mapa[String(t.trackingNumber)] = {
            estado: texto(t.status, 40) || null,
            entrega_estimada: texto(t.estimatedDelivery, 30) || null,
            enviado: texto(t.shippedAt, 30) || null,
            entregado: texto(t.deliveredAt, 30) || null,
            rastreo_url: CFG.modo === 'live' && /^https:\/\//.test(t.trackUrl || '') ? t.trackUrl : null,
            eventos,
        };
    }
    return mapa;
}

// Cancela la guía (solo si la paquetería todavía no recogió el paquete).
async function cancelar(carrier, guia) {
    const { ok, datos } = await llamar('/ship/cancel/', { carrier: String(carrier || '').toLowerCase(), trackingNumber: String(guia || '') });
    if (!ok && /already.{0,20}cancel|ya.{0,25}cancelad/i.test(explicar(datos))) return { reembolso: null };   // ya estaba cancelada
    if (!ok) throw errorEnvia(`La paquetería no canceló la guía${explicar(datos) ? ': ' + explicar(datos) : ''}`, datos, 400);
    const d = [].concat(datos.data || [])[0] || {};
    return { reembolso: precio(d.refundedAmount != null ? d.refundedAmount : d.balanceReturned) };
}

// Ciudad, estado y colonias de un código postal (API pública de Envia, sin token).
async function codigoPostal(cp) {
    const c = soloDigitos(cp);
    if (!/^\d{5}$/.test(c)) throw errorEnvia('El código postal lleva 5 dígitos', null, 400);
    let r;
    try {
        r = await fetch(`${CFG.geocodes}/zipcode/MX/${c}`, { signal: AbortSignal.timeout(10000), headers: { Accept: 'application/json' } });
    } catch {
        throw errorEnvia('No se pudo consultar el código postal; escribe la ciudad y el estado a mano', null, 504);
    }
    let datos = null;
    try { datos = await r.json(); } catch { /* respuesta vacía */ }
    const z = [].concat(datos || [])[0];
    if (!r.ok || !z) throw errorEnvia('No encontramos ese código postal', null, 404);
    const est = z.state || {};
    const codigo = codigoEstado((est.code && (est.code['2digit'] || est.code['3digit'])) || '') || codigoEstado(est.name);
    const colonias = [].concat(z.suburbs || z.colonies || [])
        .map((s) => (typeof s === 'string' ? s : (s && (s.name || s.suburb)) || ''))
        .map((s) => texto(s, 100)).filter(Boolean);
    const ciudad = z.locality || (z.municipality && (z.municipality.name || z.municipality)) || z.city || '';
    return { cp: c, estado: codigo, estado_nombre: texto(est.name, 60), ciudad: texto(typeof ciudad === 'string' ? ciudad : '', 80), colonias: [...new Set(colonias)].sort((a, b) => a.localeCompare(b, 'es')) };
}

module.exports = { CFG, ESTADOS, esSucursal, configurado, faltantes, codigoEstado, faltaDestino, claseEstado, cotizar, generar, rastrear, cancelar, codigoPostal, telefono };
