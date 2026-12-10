// =========================================================
//  Kozmok CRM - Backend (Express + PostgreSQL)
// =========================================================
const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const path = require('path');
const { Pool } = require('pg');
const dbConfig = require('./db.config.js');   // lee el .env (contraseña de la base)
// Etapa 5: defensas contra fuerza bruta, robo de sesión/credenciales e
// inyección SQL (ver SEGURIDAD.md).
const seg = require('./seguridad.js');
const dosf = require('./dosfactores.js');
const captcha = require('./captcha.js');   // Google reCAPTCHA en login, registro y recuperar contraseña   // verificación en dos pasos (app autenticadora y código por correo)
// Envío real de correos por Gmail (SMTP); sin configurar, solo se guardan.
const correo = require('./correo.js');
const paypal = require('./paypal.js');
const facturama = require('./facturama.js');
const envia = require('./envia.js');   // guías de envío con Envia.com: DHL, FedEx, Estafeta... (sandbox por defecto)   // factura electrónica CFDI 4.0 (sandbox por defecto)   // pagos con PayPal / tarjeta (sandbox por defecto)
const correo_ = correo;   // alias para funciones donde "correo" es la dirección del cliente
// Permisos por rol: el mismo archivo que arma el menú del panel.
const { PERMISOS, puedeVer } = require('./public/admin/js/permisos.js');
const Paqueterias = require('./public/js/paqueterias.js');
const Materiales = require('./public/js/materiales.js');   // materiales de construcción de los productos (lista compartida con la tienda)   // paqueterías y enlaces de rastreo (también en la tienda y el panel)

const app = express();
// Detrás de un túnel o proxy en la misma computadora (Cloudflare Tunnel,
// ngrok, Nginx) la conexión llega desde 127.0.0.1: se confía solo en ese
// proxy local para leer la IP real del visitante (X-Forwarded-For) y si
// entró por HTTPS (X-Forwarded-Proto). Así los bloqueos por intentos
// fallidos siguen siendo por persona y las cookies salen con Secure.
// Un cliente externo no puede falsificar su IP: solo se cree a loopback.
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback');
const PORT = process.env.PORT || 3000;
// Puerto 80 además del 3000: con el 80 la dirección queda sin puerto
// (http://kozmok.local/). PUERTO_WEB=no lo apaga; si está ocupado sigue
// funcionando en PORT. ESTADO_80.activo dice si se logró abrir.
const PUERTO_WEB = /^(no|0|off|false)$/i.test(String(process.env.PUERTO_WEB || '').trim()) ? null : Number(process.env.PUERTO_WEB) || 80;
const ESTADO_80 = { activo: false };
// HTTPS (opcional): si existen certs/kozmok.pem y certs/kozmok-key.pem
// (los crea `npm run certificado` con mkcert) se abre también el 443 y las
// páginas pedidas por http se mandan a https. HTTPS=no lo apaga (sirve
// para la demostración "antes": ver la contraseña viajar en texto plano).
const HTTPS_CFG = {
    apagado: /^(no|0|off|false)$/i.test(String(process.env.HTTPS || '').trim()),
    puerto: Number(process.env.PUERTO_HTTPS) || 443,
    cert: process.env.HTTPS_CERT || path.join(__dirname, 'certs', 'kozmok.pem'),
    key: process.env.HTTPS_KEY || path.join(__dirname, 'certs', 'kozmok-key.pem'),
};
const ESTADO_HTTPS = { activo: false, puerto: null };
// ":3000" o nada (si el 80 está abierto) para armar direcciones.
const sufijoPuerto = () => {
    if (ESTADO_HTTPS.activo) return ESTADO_HTTPS.puerto === 443 ? '' : `:${ESTADO_HTTPS.puerto}`;
    return ESTADO_80.activo && PUERTO_WEB === 80 ? '' : ESTADO_80.activo ? `:${PUERTO_WEB}` : `:${PORT}`;
};
// Esquema y puerto de las direcciones que se muestran (consola, correos, QR).
const protocolo = () => (ESTADO_HTTPS.activo ? 'https' : 'http');
const origenDe = (host) => `${protocolo()}://${host}${sufijoPuerto()}`;
// 0.0.0.0 = acepta conexiones de otros equipos de la misma red (celulares de
// prueba). Con HOST=127.0.0.1 en el .env solo se abre desde esta computadora.
const HOST = process.env.HOST || '0.0.0.0';
// Nombre fijo en la red local (mdns.js): http://kozmok.local:3000 sin
// importar la IP. Solo cuando la tienda se abre a la red (HOST 0.0.0.0).
const MDNS_NOMBRE = (() => {
    const v = String(process.env.MDNS_NOMBRE ?? 'kozmok').trim().toLowerCase().replace(/\.local$/, '');
    if (['', 'no', '0', 'false', 'apagado'].includes(v) || !['0.0.0.0', '::'].includes(HOST)) return null;
    return /^[a-z0-9-]{1,40}$/.test(v) ? `${v}.local` : 'kozmok.local';
})();

// IPs de esta computadora en la red local (Wi-Fi o cable), para abrir la
// tienda desde un celular conectado a la misma red.
function ipsDeRed() {
    const os = require('os');
    return Object.entries(os.networkInterfaces())
        .flatMap(([nombre, lista]) => (lista || []).map((i) => ({ nombre, ...i })))
        .filter((i) => (i.family === 'IPv4' || i.family === 4) && !i.internal && !i.address.startsWith('169.254.'))
        .map((i) => ({ nombre: i.nombre, ip: i.address }));
}

const { usaValoresPorDefecto, ...configPg } = dbConfig;
const pool = new Pool(configPg);
// Notificaciones del equipo del panel (campana y correo).
const notif = require('./notificaciones.js')({ pool, enviarCorreo, puedeVer, urlBase: () => urlBase(null), rutaPanel: (u) => panel.url(u) });
// Cupones de descuento de los clientes (bienvenida y los que da Soporte).
const cupones = require('./cupones.js')({ pool, enviarCorreo, urlBase: () => urlBase(null), niveles: () => NIVELES });

// Cabeceras de seguridad en todas las respuestas (CSP, nosniff, DENY...).
// Sin CORS: la tienda y el panel se sirven desde el mismo servidor, así
// que ningún otro sitio puede llamar a la API con la sesión del usuario.
seg.instalar(app, pool);
// Compresión gzip de lo que más pesa (JSON de la API, HTML, JS y CSS).
// El catálogo completo baja de cientos de KB a una fracción: menos
// transferencia del servidor y páginas que cargan antes en el celular.
const zlib = require('zlib');
const COMPRIMIBLE = /^(application\/json|text\/(html|css|javascript|plain)|application\/javascript|image\/svg)/;
app.use((req, res, next) => {
    if (!/\bgzip\b/.test(req.headers['accept-encoding'] || '') || req.method === 'HEAD') return next();
    const write = res.write.bind(res), end = res.end.bind(res);
    let gz = null, decidido = false;
    const decidir = () => {
        if (decidido) return; decidido = true;
        const tipo = String(res.getHeader('Content-Type') || '');
        if (res.statusCode === 204 || res.statusCode === 304 || res.getHeader('Content-Encoding') || !COMPRIMIBLE.test(tipo)) return;
        gz = zlib.createGzip({ level: 6 });
        res.removeHeader('Content-Length');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        // Control de flujo: si el socket se llena se pausa el gzip, y cuando el
        // gzip se vacía se avisa a quien escribe (sin esto, los archivos
        // grandes como style.css se quedaban esperando para siempre).
        gz.on('data', (c) => { if (write(c) === false) gz.pause(); });
        gz.on('end', () => end());
        gz.on('drain', () => res.emit('drain'));
        res.on('drain', () => gz.resume());
    };
    res.write = (chunk, enc, cb) => { decidir(); return gz ? gz.write(chunk, enc, cb) : write(chunk, enc, cb); };
    res.end = (chunk, enc, cb) => {
        decidir();
        if (!gz) return end(chunk, enc, cb);
        if (chunk && typeof chunk !== 'function') gz.end(chunk, typeof enc === 'string' ? enc : undefined); else gz.end();
        return res;
    };
    next();
});
// Panel interno en una dirección secreta (PANEL_RUTA); /admin/... da 404.
// Dentro de la ruta, cada pantalla pide sesión del equipo y un rol que la
// pueda ver (contra el robo de roles; ver panel.js).
const panel = require('./panel.js')({ dirPublico: path.join(__dirname, 'public'), dirProyecto: __dirname, pool, seg });
// Con el 80 abierto, una página pedida por :3000 (favorito o correo viejo)
// se manda a la misma dirección sin puerto. Solo páginas (GET que piden
// HTML), nunca la API: así no se rompe nada que esté a medio hacer. Sirve
// para que todo quede en una sola dirección: el navegador guarda carrito
// sin sesión, cuenta recordada y tema por dirección (con todo y puerto).
// Con HTTPS activo, cualquier página pedida por http se manda a https.
app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path === '/kozmok-ca.crt' || !/text\/html/.test(String(req.headers.accept || ''))) return next();
    if (!hostDeConfianza(req.headers.host)) return next();
    const nombre = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)/i.exec(String(req.headers.host))[1];
    if (ESTADO_HTTPS.activo && !req.secure) return res.redirect(302, `${origenDe(nombre)}${req.originalUrl}`);
    if (!ESTADO_HTTPS.activo && ESTADO_80.activo && !/^(no|0|off|false)$/i.test(String(process.env.REDIRIGIR_PUERTO || ''))
        && Number(req.socket.localPort) === Number(PORT) && /:\d+$/.test(req.headers.host)) {
        return res.redirect(302, `${origenDe(nombre)}${req.originalUrl}`);
    }
    next();
});
// El certificado raíz de la tienda (solo la parte pública, nunca la llave)
// para instalarlo en los celulares de prueba. Lo deja `npm run certificado`.
app.get('/kozmok-ca.crt', (req, res) => {
    const f = path.join(__dirname, 'certs', 'kozmok-ca.crt');
    if (!require('fs').existsSync(f)) return res.status(404).send('No hay certificado: corre npm run certificado');
    res.type('application/x-x509-ca-cert').sendFile(f);
});
app.use(panel.middleware);
app.use(panel.json);
// Imágenes y librerías casi no cambian: el navegador las guarda un día.
// HTML/JS/CSS se revalidan (ETag), así una actualización se ve al momento.
app.use(express.static(path.join(__dirname, 'public'), {
    setHeaders(res, ruta) {
        if (/\.(png|jpe?g|webp|gif|svg|ico|woff2?)$/i.test(ruta)) res.setHeader('Cache-Control', 'public, max-age=86400');
        // Las páginas no se guardan: así, después de cerrar sesión, la flecha
        // "atrás" del navegador no vuelve a mostrar la cuenta o el panel.
        else if (/\.html$/i.test(ruta)) res.setHeader('Cache-Control', 'no-store');
    },
}));
// Chart.js servido desde node_modules: las gráficas del panel funcionan sin
// internet (antes venía solo de cdnjs y sin conexión salía "Chart is not defined").
app.use('/vendor/chart.js', express.static(path.join(__dirname, 'node_modules', 'chart.js', 'dist'), { fallthrough: false, maxAge: '7d' }));
// Cuerpos JSON de máximo 100 KB (evita peticiones gigantes).
// Cuerpo JSON: 100 KB en general; los reclamos de garantía llevan hasta 3
// fotos (ya reducidas en el navegador), así que esas rutas aceptan más.
const jsonChico = express.json({ limit: '100kb' });
const jsonFotos = express.json({ limit: '6mb' });
const RUTAS_CON_FOTOS = /^\/api\/(clientes\/\d+\/(garantias\/\d+\/reclamo|reclamos\/\d+\/mensajes|tickets|tickets\/\d+\/mensajes)|admin\/(reclamos|tickets)\/\d+\/mensajes)$/;
app.use((req, res, next) => (RUTAS_CON_FOTOS.test(req.path) ? jsonFotos : jsonChico)(req, res, next));

// Capas de protección de la API, en orden:
//   1) límite de peticiones por IP, 2) origen (CSRF),
//   3) detector de inyección SQL, 4) limpieza de HTML (XSS).
// Dirección con la que los celulares tienen sesión en la tienda. El QR de
// "Entrar con mi celular" usa esa, porque el navegador guarda la sesión por
// dirección: si el celular entró por 192.168.1.70, para kozmok.local no la
// tiene. Se anota cuando llega una petición con la cookie de la tienda desde
// otro dispositivo de la red, y se guarda en .host-celular (no se sube).
const HOST_CELULAR = { host: '', archivo: path.join(__dirname, '.host-celular') };
try { HOST_CELULAR.host = require('fs').readFileSync(HOST_CELULAR.archivo, 'utf8').trim(); } catch { /* aún no hay */ }
const esLocal = (h) => /^(localhost|127\.|::1$|\[::1\]|::ffff:127\.)/i.test(String(h || ''));
app.use('/api', (req, res, next) => {
    const host = String(req.headers.host || '').toLowerCase();
    const origen = `${req.protocol}://${host}`;
    if (host && origen !== HOST_CELULAR.host && /^[a-z0-9.\-]+(:\d{1,5})?$/.test(host) && !esLocal(host) && !esLocal(seg.ipDe(req))
        && /(?:^|;\s*)kz_sesion=/.test(String(req.headers.cookie || ''))) {
        HOST_CELULAR.host = origen;
        require('fs').writeFile(HOST_CELULAR.archivo, origen + '\n', () => {});
    }
    next();
});
app.use('/api', seg.limitador({ nombre: 'api', ventanaMs: 60000, max: 600 }));
app.use('/api', seg.verificarOrigen);
app.use('/api', seg.filtroInyeccionSQL);
app.use('/api', seg.sanitizarEntrada);
// Ningún número absurdo (p. ej. 100000000000000000000000000000): se rechaza
// con un mensaje claro antes de llegar a la base. Revisa los números del
// cuerpo y los textos numéricos en campos de cantidades y dinero.
const MAX_NUMERO = 999999999;
const CAMPO_NUMERICO = /(precio|costo|monto|importe|stock|cantidad|minimo|maximo|valor|porcentaje|descuento|total|saldo|puntos|dias|meses|horas|tope|limite|ram_gb|piezas|unidades)/i;
function numeroFueraDeRango(v, campo) {
    if (typeof v === 'number') return !Number.isFinite(v) || Math.abs(v) > MAX_NUMERO;
    if (typeof v === 'string' && CAMPO_NUMERICO.test(campo) && /^\s*-?[\d.,]+(e[+-]?\d+)?\s*$/i.test(v)) {
        const n = Number(v.replace(/,/g, ''));
        return !Number.isFinite(n) || Math.abs(n) > MAX_NUMERO;
    }
    return false;
}
function buscarNumeroGigante(obj, ruta = '', prof = 0) {
    if (!obj || typeof obj !== 'object' || prof > 4) return null;
    for (const [k, v] of Object.entries(obj)) {
        const campo = ruta ? `${ruta}.${k}` : k;
        if (v && typeof v === 'object') { const r = buscarNumeroGigante(v, campo, prof + 1); if (r) return r; }
        else if (numeroFueraDeRango(v, k)) return campo;
    }
    return null;
}
app.use('/api', (req, res, next) => {
    const campo = buscarNumeroGigante(req.body);
    if (!campo) return next();
    res.status(400).json({ message: `El valor de «${campo.replace(/_/g, ' ')}» es demasiado grande (máximo ${MAX_NUMERO.toLocaleString('es-MX')}).`, campo });
});
// Límite más estricto para login, registro y recuperación de contraseña.
const limiteAuth = seg.limitador({
    nombre: 'auth', ventanaMs: 60000, max: 15,
    mensaje: 'Demasiados intentos en poco tiempo desde tu conexión. Espera un minuto e intenta de nuevo.',
});
// Y para lo que mueve dinero (pagar, recargar el monedero).
const limiteDinero = seg.limitador({ nombre: 'pagos', ventanaMs: 60000, max: 12 });

// Los identificadores de las rutas deben ser números: "/clientes/1 OR 1=1"
// se rechaza aquí, antes de llegar a la base.
['id', 'clienteId', 'ticketId', 'dirId', 'mpId', 'garId', 'pedidoId', 'productoId', 'cliente_id', 'movId', 'itemId'].forEach((p) => {
    app.param(p, (req, res, next, valor) => {
        if (seg.esId(valor)) return next();
        return res.status(400).json({ message: 'Identificador no válido' });
    });
});

// Solo se registran errores reales del servidor en la consola. Al usuario
// nunca se le muestra el detalle (SQL, tablas, pila): solo un mensaje
// genérico y un folio para buscarlo en la consola.
const asyncRoute = (fn) => (req, res, next) => fn(req, res, next).catch((err) => {
    const folio = crypto.randomBytes(3).toString('hex').toUpperCase();
    console.error(`[${folio}]`, req.method, req.originalUrl, '->', err.message);
    // El folio que ve el usuario queda en la base para que Soporte lo busque
    // (Centro de soporte y diagnóstico del ticket). Sin lo que va después
    // del "?": ahí pueden ir tokens. (Tomado de la rama de Gael.)
    if (!(err.code && String(err.code).startsWith('22')) && !(err.code === 'P0001' && err.hint === 'control_interno')) {
        pool.query('INSERT INTO errores_servidor (folio, metodo, ruta, mensaje, usuario_id, cliente_id) VALUES ($1,$2,$3,$4,$5,$6)',
            [folio, req.method, String(req.originalUrl || '').split('?')[0].slice(0, 200), String(err.message || '').slice(0, 300),
                req.usuario ? req.usuario.id : null, req.cliente ? req.cliente.id : null]).catch(() => {});
    }
    if (res.headersSent) return;
    if (err.code && String(err.code).startsWith('22')) return res.status(400).json({ message: seg.mensajeSeguro(err) });
    // La base rechazó un cambio prohibido (control interno): 409 con su motivo
    if (err.code === 'P0001' && err.hint === 'control_interno') {
        seg.registrarEvento(req, { tipo: 'control_interno', severidad: 'alta', detalle: err.message.slice(0, 250), usuario_id: req.usuario ? req.usuario.id : null });
        return res.status(409).json({ message: err.message });
    }
    res.status(500).json({ error: 'Error del servidor', message: 'Ocurrió un error interno. Intenta de nuevo.', folio });
});

// =========================================================
// MIDDLEWARE DE AUTENTICACIÓN (equipo interno)
// La sesión es un token aleatorio en la cookie HttpOnly "kz_admin" (o en
// el header Authorization: Bearer, para Postman). Se valida contra la
// tabla sesiones: que exista, no esté revocada ni vencida y sea del
// mismo navegador que la abrió.
// =========================================================
async function requireUsuario(req, res, next) {
    try {
        const s = await seg.leerSesion(req, 'usuario');
        if (!s) return res.status(401).json({ message: 'Sesión no encontrada o vencida. Inicia sesión de nuevo.' });
        const result = await pool.query('SELECT id, nombre, email, rol, activo, password_debil FROM usuarios WHERE id = $1', [s.usuario_id]);
        if (result.rows.length === 0 || !result.rows[0].activo) {
            await seg.revocarSesion(s.id, 'cuenta inactiva');
            return res.status(403).json({ message: 'Cuenta inactiva o inexistente' });
        }
        req.usuario = result.rows[0];
        req.sesion = s;
        next();
    } catch (e) {
        console.error('requireUsuario ->', e.message);
        return res.status(401).json({ message: 'No autenticado' });
    }
}

function requireAdmin(req, res, next) {
    if (!req.usuario || req.usuario.rol !== 'admin') {
        return res.status(403).json({ message: 'Esta acción requiere rol de administrador' });
    }
    next();
}

// Roles empresariales del ERP (como en SAP, Odoo o Dynamics): administrador,
// ventas, logística y soporte. Para agregar uno nuevo: añádelo aquí, en el CHECK de
// la tabla usuarios (db/database.sql) y en PERMISOS (public/admin/js/permisos.js).
const ROLES_INTERNOS = {
    admin:     { nombre: 'Administrador', descripcion: 'Acceso total: CRM, SCM y ERP, cuentas, Nivel ERP y Panel por rol.' },
    ventas:    { nombre: 'Ventas',        descripcion: 'Clientes (CRM), consulta de productos (SCM), captura de órdenes de clientes (ERP), reportes y su actividad.' },
    logistica: { nombre: 'Logística',     descripcion: 'Productos e inventario con su reposición (SCM), captura, surtido y envío de las órdenes de clientes (ERP) y reportes.' },
    soporte:   { nombre: 'Soporte',       descripcion: 'Atención a clientes: Centro de soporte, tickets, reclamos de garantía, devoluciones y reseñas, con la ficha del cliente y sus pedidos a la mano.' },
};

// Middleware: el rol del usuario debe tener AL MENOS UNO de estos permisos
// (claves de PERMISOS en permisos.js).
function requirePermiso(...claves) {
    return (req, res, next) => {
        if (req.usuario && claves.some((k) => puedeVer(req.usuario.rol, k))) return next();
        return res.status(403).json({ message: 'Tu rol no tiene acceso a esta sección' });
    };
}

// =========================================================
// MIDDLEWARE DE AUTENTICACIÓN (cliente / tienda)
// Cookie HttpOnly "kz_sesion" que emiten el login y el registro.
// Obliga a iniciar sesión para el carrito, los pedidos y el perfil.
// =========================================================
async function requireCliente(req, res, next) {
    try {
        const s = await seg.leerSesion(req, 'cliente');
        if (!s) return res.status(401).json({ message: 'Inicia sesión para continuar' });
        const r = await pool.query(
            "SELECT id, nombre, correo FROM clientes WHERE id = $1 AND estado_cliente = 'activo'",
            [s.cliente_id]
        );
        if (r.rows.length === 0) {
            await seg.revocarSesion(s.id, 'cliente inactivo');
            return res.status(401).json({ message: 'Sesión no válida' });
        }
        req.cliente = r.rows[0];
        req.sesion = s;
        next();
    } catch (e) {
        console.error('requireCliente ->', e.message);
        return res.status(401).json({ message: 'Inicia sesión para continuar' });
    }
}

// El :id (o :clienteId) de la ruta debe ser el propio cliente autenticado.
// Si no, es un intento de ver datos ajenos (IDOR): se rechaza y se registra.
function mismoCliente(req, res, next) {
    const pedido = req.params.id ?? req.params.clienteId ?? req.params.cliente_id;
    if (String(req.cliente.id) !== String(pedido)) {
        seg.registrarEvento(req, { tipo: 'acceso_ajeno', severidad: 'media', cliente_id: req.cliente.id, detalle: `El cliente ${req.cliente.id} intentó usar datos del cliente ${pedido}` });
        return res.status(403).json({ message: 'No puedes ver ni modificar datos de otra cuenta' });
    }
    next();
}

// Id del cliente de una sesión opcional (rutas públicas), o null.
async function clienteDeSesion(req) {
    try { const s = await seg.leerSesion(req, 'cliente'); return s ? Number(s.cliente_id) : null; }
    catch { return null; }
}

// Correos que manda el sistema. Siempre quedan en la tabla correos_salida
// (se ven en el panel: Cuenta → Seguridad → Correos enviados). Si hay
// cuenta de Gmail configurada en el .env (SMTP_USUARIO / SMTP_PASSWORD),
// además se mandan de verdad: la fila queda "pendiente" y el despachador
// la envía en cuanto se confirma la transacción (si la transacción se
// deshace, el correo nunca sale). Si falla, se reintenta hasta 3 veces.
//   boton: { texto, url } -> botón grande en la versión HTML del correo.
// La bandeja real de un correo: Gmail ignora los puntos y lo que va después
// de "+" (juan.perez+1@gmail.com llega a juanperez@gmail.com); Outlook, iCloud
// y Proton ignoran el "+algo". Sirve para no crear dos cuentas con la misma
// bandeja (p. ej. para juntar cupones de bienvenida).
const SQL_BANDEJA_CORREO = `CREATE OR REPLACE FUNCTION fn_bandeja_correo(c TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE
    WHEN split_part(lower(trim(c)), '@', 2) IN ('gmail.com', 'googlemail.com')
      THEN replace(split_part(split_part(lower(trim(c)), '@', 1), '+', 1), '.', '') || '@gmail.com'
    WHEN split_part(lower(trim(c)), '@', 2) IN ('outlook.com', 'outlook.es', 'hotmail.com', 'hotmail.es', 'hotmail.com.mx',
         'live.com', 'live.com.mx', 'icloud.com', 'me.com', 'protonmail.com', 'proton.me')
      THEN split_part(split_part(lower(trim(c)), '@', 1), '+', 1) || '@' || split_part(lower(trim(c)), '@', 2)
    ELSE lower(trim(c))
  END
$f$;
CREATE INDEX IF NOT EXISTS idx_clientes_bandeja ON clientes (fn_bandeja_correo(correo));`;

// Avisos dentro de la cuenta del cliente (campana de la tienda).
const SQL_NOTIFICACIONES_CLIENTE = `-- Avisos para el cliente dentro de su cuenta (campana de la tienda).
CREATE TABLE IF NOT EXISTS notificaciones_cliente (
    id          SERIAL PRIMARY KEY,
    cliente_id  INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    categoria   VARCHAR(20) NOT NULL DEFAULT 'general',
    titulo      VARCHAR(200) NOT NULL,
    cuerpo      VARCHAR(400),
    url         VARCHAR(300),
    leida       BOOLEAN NOT NULL DEFAULT FALSE,
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_notif_cliente ON notificaciones_cliente(cliente_id, id DESC);

-- Cada cambio de estado de un pedido le avisa al cliente al momento, venga
-- de donde venga (panel, ERP, PayPal, vencimiento), haya o no Gmail.
CREATE OR REPLACE FUNCTION fn_notificar_pedido() RETURNS TRIGGER AS $f$
DECLARE titulo TEXT; cuerpo TEXT; url TEXT;
BEGIN
    IF NEW.cliente_id IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND OLD.estado IS NOT DISTINCT FROM NEW.estado THEN RETURN NEW; END IF;
    -- PayPal pendiente: el cliente está pagando en ese momento.
    IF NEW.estado = 'pendiente' AND NEW.metodo_tipo = 'paypal' THEN RETURN NEW; END IF;
    -- Lo regresó él mismo al carrito: no hace falta avisarle.
    IF NEW.estado = 'cancelado' AND COALESCE(NEW.notas, '') ILIKE '%regresó al carrito%' THEN RETURN NEW; END IF;
    titulo := CASE NEW.estado
        WHEN 'pendiente'  THEN 'Tu pedido está apartado: falta el pago'
        WHEN 'confirmado' THEN CASE WHEN TG_OP = 'UPDATE' AND OLD.estado = 'pendiente' THEN 'Recibimos tu pago' ELSE 'Recibimos tu pedido' END
        WHEN 'procesando' THEN 'Estamos preparando tu pedido'
        WHEN 'enviado'    THEN 'Tu pedido va en camino'
        WHEN 'entregado'  THEN '¡Tu pedido fue entregado!'
        WHEN 'cancelado'  THEN 'Tu pedido se canceló'
        ELSE NULL END;
    IF titulo IS NULL THEN RETURN NEW; END IF;
    cuerpo := NEW.numero_orden || ' por $' || to_char(NEW.total, 'FM999,999,990.00');
    -- Al enviarse, el aviso ya trae la paquetería y la guía para rastrearlo.
    IF NEW.estado = 'enviado' AND COALESCE(NEW.numero_guia, '') <> '' THEN
        cuerpo := cuerpo || ' · ' || COALESCE(NULLIF(NEW.transportista, ''), 'Paquetería') || ', guía ' || NEW.numero_guia;
    END IF;
    url := CASE WHEN NEW.estado = 'pendiente' THEN '/recibo.html?id=' || NEW.id ELSE '/pedidos.html?pedido=' || NEW.id END;
    INSERT INTO notificaciones_cliente (cliente_id, categoria, titulo, cuerpo, url) VALUES (NEW.cliente_id, 'pedido', titulo, cuerpo, url);
    RETURN NEW;
END;
$f$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_notificar_pedido ON pedidos;
CREATE TRIGGER trg_notificar_pedido AFTER INSERT OR UPDATE OF estado ON pedidos
    FOR EACH ROW EXECUTE FUNCTION fn_notificar_pedido();
`;
async function notificarCliente(db, clienteId, { categoria = 'general', titulo, cuerpo = '', url = null }) {
    if (!clienteId || !titulo) return;
    await db.query('INSERT INTO notificaciones_cliente (cliente_id, categoria, titulo, cuerpo, url) VALUES ($1,$2,$3,$4,$5)',
        [clienteId, String(categoria).slice(0, 20), String(titulo).slice(0, 200), String(cuerpo || '').slice(0, 400) || null, url ? String(url).slice(0, 300) : null]);
}
// Qué correos al cliente también son aviso en su cuenta. Los de códigos y
// enlaces de un solo uso (registro, verificación, recuperar contraseña)
// no: un aviso no debe guardar ni repetir un enlace con token.
const AVISO_DE_CORREO = { soporte: 'soporte', garantia: 'garantia', cupon: 'cupon', resena: 'resena', crm: 'mensaje',
    pedido: 'pedido', favoritos: 'favoritos', boletin: 'promo', seguridad: 'seguridad' };
const PAGINA_DE_AVISO = { soporte: '/soporte.html', garantia: '/garantias.html', cupon: '/cupones.html', resena: '/resenas.html', mensaje: '/perfil.html',
    pedido: '/pedidos.html', favoritos: '/favoritos.html', promo: '/index.html?promocion=1', seguridad: '/seguridad.html' };
function avisoDeCorreo({ asunto, cuerpo, tipo, boton }) {
    const categoria = AVISO_DE_CORREO[tipo];
    if (!categoria) return null;
    // Primer párrafo después del saludo, sin enlaces.
    const parrafos = String(cuerpo || '').split(/\n{2,}/).map((x) => x.trim()).filter((x) => x && !/^(Hola|Buen[ao]s?)\b[^\n]{0,40}[:,!]$/.test(x));
    let resumen = (parrafos[0] || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
    if (resumen.endsWith(':') && parrafos[1]) resumen += ' ' + parrafos[1].split('\n')[0].replace(/^- /, '');
    resumen = resumen.slice(0, 240);
    // Solo un enlace interno y sin tokens (nada de /baja, restablecer, t=…).
    let url = null;
    try {
        if (boton && boton.url) {
            const u = new URL(boton.url, 'http://x');
            const ruta = u.pathname + u.search;
            if (!/token|[?&]t=|\/baja|restablecer|activar|recuperar|verificar|\/kz-|\/admin/i.test(ruta) && ruta.startsWith('/')) url = ruta;
        }
    } catch { /* sin enlace */ }
    return { categoria, titulo: asunto, cuerpo: resumen, url: url || PAGINA_DE_AVISO[categoria] };
}
async function enviarCorreo(db, { para, asunto, cuerpo, tipo = 'general', cliente_id = null, pedido_id = null, boton = null, bajaUrl = null, extraHtml = '', notificar = true }) {
    // El aviso en la cuenta va aunque no haya correo o Gmail (misma transacción).
    if (cliente_id && notificar) {
        const aviso = avisoDeCorreo({ asunto, cuerpo, tipo, boton });
        if (aviso) await notificarCliente(db, cliente_id, aviso);
    }
    if (!para) return;
    if (bajaUrl) cuerpo += `\n\n---\nRecibes este correo porque lo activaste en tus preferencias de Kozmok. Para dejar de recibirlo: ${bajaUrl}`;
    const html = htmlCorreo({ asunto, cuerpo: bajaUrl ? cuerpo.split('\n\n---\n')[0] : cuerpo, boton, bajaUrl, extraHtml });
    const r = await db.query(
        `INSERT INTO correos_salida (para, asunto, cuerpo, html, tipo, cliente_id, pedido_id, estado)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [para, String(asunto).slice(0, 200), cuerpo, html, tipo, cliente_id, pedido_id, correo.configurado() ? 'pendiente' : 'sin_smtp']);
    programarDespacho();
    return r.rows[0].id;
}

// Versión HTML del correo (los clientes de correo no aceptan CSS externo,
// así que todo va en estilos en línea). El texto se escapa siempre.
// Paleta y tipografía de la tienda (estilo "arcade" de arcade.css) para
// los correos. Los clientes de correo no cargan fuentes web ni CSS externo,
// así que todo va en estilos en línea con fuentes de respaldo parecidas.
const KZ = {
    fondo: '#0B0E14', panel: '#151B27', panel2: '#1D2534', linea: '#2A3446',
    texto: '#EDF0F6', suave: '#8A93A7', acento: '#6E8BF0', acentoClaro: '#8DA4F5', exito: '#4FC98A',
    titulo: "'Archivo Black','Arial Black','Segoe UI Black',Impact,Arial,sans-serif",
    cuerpo: "Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
    mono: "'IBM Plex Mono',Consolas,'Courier New',monospace",
};
function htmlCorreo({ asunto, cuerpo, boton, bajaUrl = null, extraHtml = '' }) {
    const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let texto = String(cuerpo || '');
    // La tabla de productos (extraHtml) va en lugar de la lista "- …" del texto plano.
    const MARCA = '\u0001';
    let tablaPuesta = false;
    if (extraHtml && /(^|\n)- /.test(texto)) {
        texto = texto.replace(/(^|\n)(- [^\n]*(\n|$))+/, `$1\n${MARCA}\n\n`);
        tablaPuesta = true;
    }
    const enlace = (t) => t.replace(/(https?:\/\/[^\s<]+)/g, `<a href="$1" style="color:${KZ.acentoClaro};word-break:break-all">$1</a>`);
    // Folios y códigos (KZ-93FW884D, TK-1009, DEV-00012, ORD-…) -> etiqueta mono.
    const CODIGO = /^[A-Z]{2,5}-[A-Z0-9-]{3,}$/;
    const chip = (t) => `<span style="display:inline-block;padding:3px 9px;background:${KZ.fondo};border:1px solid ${KZ.acento};border-radius:6px;font-family:${KZ.mono};font-size:14px;font-weight:bold;letter-spacing:.5px;color:#ffffff">${esc(t)}</span>`;
    // Un bloque con renglones "- …" se muestra como tarjeta de datos: el
    // renglón de arriba (si no empieza con "- ") es su título; "Clave: valor"
    // va en dos columnas y lo demás con una viñeta del color de la tienda.
    const tarjeta = (p) => {
        const lineas = p.split('\n');
        const titulo = lineas[0].startsWith('- ') ? '' : lineas.shift();
        const filas = lineas.map((l) => {
            const t = l.replace(/^- /, '').trim();
            const kv = /^([^:]{2,30}):\s+(.+)$/.exec(t);
            if (kv) return `<tr>
                <td style="padding:7px 0;border-top:1px solid ${KZ.linea};font-size:13px;color:${KZ.suave};vertical-align:top;white-space:nowrap;padding-right:14px">${esc(kv[1])}</td>
                <td align="right" style="padding:7px 0;border-top:1px solid ${KZ.linea};font-size:14px;font-weight:bold;color:#ffffff">${CODIGO.test(kv[2]) ? chip(kv[2]) : enlace(esc(kv[2]))}</td></tr>`;
            return `<tr><td colspan="2" style="padding:7px 0;border-top:1px solid ${KZ.linea};font-size:14px;color:${KZ.texto}">
                <span style="display:inline-block;width:7px;height:7px;margin:0 9px 2px 0;background:${KZ.acento};vertical-align:middle"></span>${enlace(esc(t))}</td></tr>`;
        }).join('');
        return `
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 18px;background:${KZ.panel2};border:1px solid ${KZ.linea};border-left:4px solid ${KZ.acento};border-radius:10px">
            <tr><td style="padding:14px 18px 8px">
              ${titulo ? `<div style="margin:0 0 8px;font-family:${KZ.titulo};font-size:16px;font-style:italic;font-weight:900;text-transform:uppercase;color:#ffffff">${esc(titulo)}</div>` : ''}
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${filas}</table>
            </td></tr>
          </table>`;
    };
    let primero = true;
    const parrafos = (t) => t.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => {
        if (p === MARCA) return extraHtml;
        // Un código de 6 dígitos solo en su párrafo -> caja grande
        if (/^\d{6}$/.test(p)) return `
          <table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:6px auto 20px"><tr>
            <td style="background:${KZ.fondo};border:2px solid ${KZ.acento};border-right:6px solid ${KZ.acento};border-bottom:6px solid ${KZ.acento};border-radius:10px;padding:14px 26px;font-family:${KZ.mono};font-size:32px;font-weight:bold;letter-spacing:10px;color:#ffffff;text-align:center">${p}</td>
          </tr></table>`;
        // Un folio o código solo en su párrafo -> etiqueta centrada
        if (CODIGO.test(p)) return `<p style="margin:0 0 16px;text-align:center">${chip(p)}</p>`;
        const lineas = p.split('\n');
        if (lineas.some((l) => l.startsWith('- ')) && lineas.slice(1).every((l) => l.startsWith('- '))) return tarjeta(p);
        // Avisos ("Recuerda: nunca te pediremos tu contraseña…") en una nota aparte
        const nota = /^(Recuerda|Importante|Nota|Aviso):\s*([\s\S]+)$/.exec(p);
        if (nota) return `
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 16px;background:${KZ.fondo};border:1px dashed ${KZ.linea};border-radius:10px"><tr>
            <td style="padding:11px 14px;font-size:13px;line-height:1.5;color:${KZ.suave}"><strong style="color:${KZ.acentoClaro}">${esc(nota[1])}:</strong> ${enlace(esc(nota[2]).replace(/\n/g, '<br>'))}</td>
          </tr></table>`;
        // El saludo ("Hola Ana:") un poco más grande
        const saludo = primero && /^(Hola|Buen[ao]s?)\b[^\n]{0,40}[:,!]$/.test(p);
        primero = false;
        return `<p style="margin:0 0 14px;line-height:1.6;color:${saludo ? '#ffffff' : KZ.texto};${saludo ? 'font-size:17px;font-weight:bold' : ''}">${enlace(esc(p).replace(/\n/g, '<br>'))}</p>`;
    }).join('');
    // El botón va donde estaba el enlace en el texto (o al final).
    const i = boton && boton.url ? texto.indexOf(boton.url) : -1;
    const antes = i >= 0 ? texto.slice(0, i) : texto;
    const despues = i >= 0 ? texto.slice(i + boton.url.length) : '';
    // Botón como en la tienda: blanco, contorno oscuro y sombra sólida del
    // color del tema (se arma con bordes porque Gmail ignora box-shadow).
    const btn = boton && boton.url ? `
          <table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:24px auto 18px"><tr>
            <td style="background:#ffffff;border:2px solid ${KZ.fondo};border-right:6px solid ${KZ.acento};border-bottom:6px solid ${KZ.acento};border-radius:8px">
              <a href="${esc(boton.url)}" style="display:inline-block;padding:14px 32px;font-family:${KZ.titulo};font-size:15px;font-style:italic;font-weight:900;text-transform:uppercase;letter-spacing:.3px;color:${KZ.fondo};text-decoration:none">${esc(boton.texto || 'Abrir')}</a>
            </td>
          </tr></table>
          <p style="margin:0 0 16px;font-size:12px;line-height:1.5;color:${KZ.suave};text-align:center">¿No funciona el botón? Copia este enlace:<br><span style="word-break:break-all;color:${KZ.acentoClaro}">${esc(boton.url)}</span></p>` : '';
    const pie = bajaUrl
        ? `Recibes este correo porque lo activaste en tus preferencias de Kozmok. <a href="${esc(bajaUrl)}" style="color:${KZ.suave};text-decoration:underline">Dejar de recibir estos correos</a>.`
        : 'Recibiste este correo porque tienes una cuenta en Kozmok. Si no reconoces esta actividad, ignóralo o contáctanos.';
    const cuerpoHtml = `${parrafos(antes)}${tablaPuesta ? '' : extraHtml}${btn}${parrafos(despues)}`;
    return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light"><title>${esc(asunto)}</title></head>
<body style="margin:0;padding:0;background:${KZ.fondo};font-family:${KZ.cuerpo};color:${KZ.texto}">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${KZ.fondo}" style="background:${KZ.fondo};padding:28px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${KZ.panel}" style="max-width:580px;background:${KZ.panel};border:2px solid ${KZ.linea};border-right:6px solid ${KZ.acento};border-bottom:6px solid ${KZ.acento};border-radius:14px;overflow:hidden">
        <tr><td style="padding:18px 28px;border-bottom:2px solid ${KZ.linea}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:middle;width:44px"><img src="cid:kzk-logo" width="40" height="40" alt="KZK" style="display:block;border:0;border-radius:10px"></td>
            <td style="vertical-align:middle;padding-left:12px;font-family:${KZ.titulo};font-size:22px;font-style:italic;font-weight:900;letter-spacing:.5px;text-transform:uppercase;color:#ffffff">Kozmok</td>
          </tr></table>
        </td></tr>
        <tr><td height="4" style="height:4px;line-height:4px;font-size:0;background:${KZ.acento}">&nbsp;</td></tr>
        <!-- Encabezado con Tibu saludando -->
        <tr><td style="padding:22px 28px 6px;background:${KZ.panel2}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:middle">
              <table role="presentation" cellpadding="0" cellspacing="0"><tr>
                <td style="width:8px;background:${KZ.acento};border:2px solid ${KZ.fondo}">&nbsp;</td>
                <td style="padding-left:12px;font-family:${KZ.titulo};font-size:21px;line-height:1.15;font-style:italic;font-weight:900;text-transform:uppercase;color:#ffffff">${esc(asunto).replace(/\b([A-Z]{2,5})-(\d)/g, '$1&#8209;$2')}</td>
              </tr></table>
            </td>
            <td align="right" style="vertical-align:bottom;width:96px;padding-left:12px"><img src="cid:kzk-tibu" width="88" height="96" alt="Tibu, la mascota de Kozmok" style="display:block;border:0"></td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:24px 28px 12px;font-size:15px">
          ${cuerpoHtml}
        </td></tr>
        <tr><td style="padding:16px 28px 20px;background:${KZ.panel2};border-top:2px solid ${KZ.linea}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:top;width:40px;padding-right:12px"><img src="cid:kzk-tibu-pixel" width="32" height="35" alt="" style="display:block;border:0"></td>
            <td style="font-size:12px;line-height:1.55;color:${KZ.suave}">${pie}<br><span style="font-family:${KZ.titulo};font-style:italic;font-weight:900;text-transform:uppercase;color:${KZ.acento}">Kozmok</span> · Cómputo y electrónica con garantía directa</td>
          </tr></table>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

// Despachador de la bandeja de salida: manda los correos pendientes.
let despachando = false;
let despachoProgramado = null;
function programarDespacho(ms = 400) {
    if (!correo.configurado() || despachoProgramado) return;
    despachoProgramado = setTimeout(() => { despachoProgramado = null; despacharCorreos(); }, ms);
}
async function despacharCorreos() {
    if (!correo.configurado() || despachando) return;
    despachando = true;
    try {
        // Lo que lleva más de un día sin salir ya no se manda (un enlace
        // de recuperación de ayer ya venció, por ejemplo).
        await pool.query(`UPDATE correos_salida SET estado = 'error', error = COALESCE(error, 'No se pudo enviar a tiempo')
                          WHERE estado = 'pendiente' AND fecha < CURRENT_TIMESTAMP - INTERVAL '1 day'`);
        const r = await pool.query(
            `SELECT id, para, asunto, cuerpo, html, intentos FROM correos_salida
             WHERE estado = 'pendiente' ORDER BY fecha ASC LIMIT 20`);
        for (const c of r.rows) {
            try {
                await correo.enviar({ para: c.para, asunto: c.asunto, texto: c.cuerpo, html: c.html });
                await pool.query(`UPDATE correos_salida SET estado = 'enviado', enviado = CURRENT_TIMESTAMP, intentos = intentos + 1, error = NULL WHERE id = $1`, [c.id]);
            } catch (e) {
                const intentos = Number(c.intentos || 0) + 1;
                const msg = correo.explicarError(e);
                await pool.query(`UPDATE correos_salida SET intentos = $2, error = $3, estado = $4 WHERE id = $1`,
                    [c.id, intentos, msg.slice(0, 300), intentos >= 3 ? 'error' : 'pendiente']);
                console.error(`Correo #${c.id} a ${c.para} no se envió (intento ${intentos}): ${msg}`);
            }
        }
    } catch (e) {
        console.error('Despachador de correos:', e.message);
    } finally { despachando = false; }
}

// "Chrome en Windows" a partir del user-agent (para avisos de seguridad).
function descripcionDispositivo(ua = '') {
    const nav = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
    const so = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'otro sistema';
    return `${nav} en ${so}`;
}

// =========================================================
// BITÁCORA DE AUDITORÍA (control interno)
// Toda acción sensible del equipo queda aquí con quién, cuándo (reloj de
// la base de datos, no de la computadora del empleado), desde qué IP, qué
// había antes y qué quedó después. La tabla es "solo agregar" y va
// encadenada con SHA-256 (ver db/control_interno.sql).
// =========================================================
async function auditar(db, req, { accion, entidad, entidad_id = null, antes = null, despues = null, motivo = null }) {
    const u = (req && req.usuario) || {};
    await db.query(
        `INSERT INTO auditoria (usuario_id, usuario_nombre, rol, accion, entidad, entidad_id, antes, despues, motivo, ip)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [u.id || null, u.nombre || (u.id ? null : 'Sistema'), u.rol || null, accion, entidad,
            entidad_id == null ? null : String(entidad_id),
            antes == null ? null : JSON.stringify(antes), despues == null ? null : JSON.stringify(despues),
            motivo ? String(motivo).slice(0, 1000) : null, req ? seg.ipDe(req) : null]);
}
// Solo los campos que cambiaron (para no llenar la bitácora de ruido)
function diferencias(antes, despues, campos) {
    const a = {}, d = {};
    for (const k of campos) {
        if (despues[k] === undefined) continue;
        if (String(antes[k] ?? '') !== String(despues[k] ?? '')) { a[k] = antes[k] ?? null; d[k] = despues[k] ?? null; }
    }
    return Object.keys(d).length ? { antes: a, despues: d } : null;
}

// Dirección pública de la tienda para los enlaces de los correos. Si no se
// define URL_PUBLICA en el .env se usa la dirección con la que se abrió la
// página, pero solo si es esta computadora o una IP de la red local: el
// encabezado Host lo escribe quien hace la petición, y si se aceptara tal
// cual alguien podría pedir la recuperación de otra cuenta con su propio
// dominio y recibir el enlace (con el token) cuando la víctima lo abra.
// Con un dominio propio hay que definir URL_PUBLICA.
function hostDeConfianza(host) {
    const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(String(host || '').trim());
    if (!m) return false;
    const nombre = m[1].toLowerCase().replace(/^\[|\]$/g, '');
    if (nombre === 'localhost' || nombre === '::1' || (MDNS_NOMBRE && nombre === MDNS_NOMBRE)) return true;
    const ip = nombre.split('.').map(Number);
    if (ip.length === 4 && ip.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
        if (ip[0] === 127 || ip[0] === 10 || (ip[0] === 192 && ip[1] === 168) || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31)) return true;
    }
    return ipsDeRed().some((x) => x.ip === nombre);
}
function urlPublica(req) {
    const base = (process.env.URL_PUBLICA || '').trim().replace(/\/+$/, '');
    if (/^https?:\/\/[^\s/]+/.test(base)) return base;
    if (hostDeConfianza(req.headers.host)) return `${req.protocol || 'http'}://${req.headers.host}`;
    return origenDe('localhost');
}

// =========================================================
// CLUB KOZMOK (recompensas por puntos)
//   - Se gana: floor(subtotal / 20) * multiplicador del nivel
//   - Se canjea: 100 puntos = $10  (VALOR_PUNTO = 0.10)
//   - Nivel: el mayor entre el que dan las compras totales ($)
//     y el que dan la frecuencia (número de compras).
// =========================================================
const VALOR_PUNTO = 0.10;
const NIVELES = [
    { clave: 'bronce',  nombre: 'Bronce',  multiplicador: 1.0,  minGasto: 0,      minCompras: 0 },
    { clave: 'plata',   nombre: 'Plata',   multiplicador: 1.15, minGasto: 15000,  minCompras: 2 },
    { clave: 'oro',     nombre: 'Oro',     multiplicador: 1.3,  minGasto: 50000,  minCompras: 5 },
    { clave: 'platino', nombre: 'Platino', multiplicador: 1.6,  minGasto: 120000, minCompras: 10 },
];
function nivelRecompensas(valorTotal = 0, totalCompras = 0) {
    let idx = 0;
    for (let i = 0; i < NIVELES.length; i++) {
        if (Number(valorTotal) >= NIVELES[i].minGasto || Number(totalCompras) >= NIVELES[i].minCompras) idx = i;
    }
    const actual = NIVELES[idx];
    const siguiente = NIVELES[idx + 1] || null;
    return { indice: idx, actual, siguiente };
}

// Puntos que da una compra: lo pagado por los productos y garantías (ya con
// promociones, antes de impuestos y envío) / 20, por el multiplicador del
// nivel. Es la misma regla para lo que se muestra ANTES de comprar
// (catálogo, carrito, checkout) y lo que se abona al pagar.
const PESOS_POR_PUNTO = 20;
function puntosPorCompra(monto, nivel = NIVELES[0]) {
    return Math.max(0, Math.floor((Number(monto) / PESOS_POR_PUNTO) * Number(nivel.multiplicador || 1)));
}
async function nivelDeCliente(clienteId, db = pool) {
    if (!clienteId) return NIVELES[0];
    const m = await db.query(
        'SELECT COALESCE(valor_total_compras,0) AS gasto, COALESCE(total_compras,0) AS compras FROM metricas_clientes WHERE cliente_id = $1',
        [clienteId]);
    return nivelRecompensas(m.rows[0]?.gasto || 0, m.rows[0]?.compras || 0).actual;
}

// Código único de socio para el QR de la tarjeta virtual (formato KZMX-XXXXXX).
function generarCodigoSocio() {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin I/O/0/1 para que sea legible
    let s = '';
    for (let i = 0; i < 6; i++) s += abc[Math.floor(Math.random() * abc.length)];
    return 'KZMX-' + s;
}

// Detecta la marca de una tarjeta por su número (solo para guardar la marca;
// el número completo y el CVV NUNCA se almacenan).
function marcaTarjeta(numero) {
    const n = String(numero || '').replace(/\D/g, '');
    if (/^4/.test(n)) return 'visa';
    if (/^(5[1-5]|2[2-7])/.test(n)) return 'mastercard';
    if (/^3[47]/.test(n)) return 'amex';
    return 'otra';
}
async function estadoRecompensas(clienteId) {
    const c = await pool.query('SELECT puntos FROM clientes WHERE id = $1', [clienteId]);
    if (c.rows.length === 0) return null;
    const m = await pool.query(
        'SELECT COALESCE(valor_total_compras,0) AS gasto, COALESCE(total_compras,0) AS compras FROM metricas_clientes WHERE cliente_id = $1',
        [clienteId]
    );
    const gasto = Number(m.rows[0]?.gasto || 0);
    const compras = Number(m.rows[0]?.compras || 0);
    const { actual, siguiente } = nivelRecompensas(gasto, compras);
    let progreso = 1;
    if (siguiente) {
        const porGasto = Math.min(1, gasto / siguiente.minGasto);
        const porCompras = Math.min(1, compras / siguiente.minCompras);
        progreso = Math.max(porGasto, porCompras);
    }
    return {
        puntos: c.rows[0].puntos,
        valor_en_dinero: Math.round(c.rows[0].puntos * VALOR_PUNTO * 100) / 100,
        valor_punto: VALOR_PUNTO,
        gasto_total: gasto,
        compras_total: compras,
        nivel: actual,
        siguiente_nivel: siguiente,
        progreso: Math.round(progreso * 100),
        niveles: NIVELES,
        pesos_por_punto: PESOS_POR_PUNTO,
    };
}

// =========================================================
// AUTENTICACIÓN (Etapa 5: sesiones seguras y fuerza bruta)
//   - Mismo mensaje y mismo tiempo exista o no el correo.
//   - Cada fallo cuenta para el bloqueo de la cuenta y de la IP.
//   - La sesión va en una cookie HttpOnly con token aleatorio.
// =========================================================

const CAMPOS_CLIENTE = `id, nombre, correo, telefono, empresa, direccion, ciudad, estado, codigo_postal,
                        etapa_crm, puntos, codigo_socio, fecha_registro, correo_verificado, password_debil`;

// ---------------------------------------------------------
// Verificación de correo: al registrarse llega un código de 6 dígitos y,
// hasta escribirlo, la cuenta puede navegar y llenar el carrito pero no
// comprar. Sin Gmail configurado no hay cómo mandar el código, así que la
// cuenta queda verificada de una vez (como antes).
// ---------------------------------------------------------
const VERIF_MINUTOS = 30;
const VERIF_MAX_INTENTOS = 5;
const VERIF_ESPERA_REENVIO_S = 60;
function nuevoCodigoVerificacion() {
    return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}
const hashCodigo = (clienteId, codigo) => crypto.createHash('sha256').update(`${clienteId}:${codigo}`).digest('hex');

// Guarda un código nuevo y manda el correo. db puede ser una transacción.
async function enviarCodigoVerificacion(db, req, cliente, { bienvenida = false, creadaPor = null } = {}) {
    const codigo = nuevoCodigoVerificacion();
    await db.query(
        `UPDATE clientes SET verificacion_hash = $2, verificacion_intentos = 0,
                verificacion_expira = CURRENT_TIMESTAMP + ($3 || ' minutes')::interval,
                verificacion_enviada = CURRENT_TIMESTAMP
         WHERE id = $1`, [cliente.id, hashCodigo(cliente.id, codigo), String(VERIF_MINUTOS)]);
    const enlace = `${urlPublica(req)}/verificar.html`;
    await enviarCorreo(db, {
        para: cliente.correo, tipo: bienvenida ? 'registro' : 'verificacion', cliente_id: cliente.id,
        asunto: bienvenida ? `¡Bienvenido a Kozmok! Tu código es ${codigo}` : `Tu código de Kozmok es ${codigo}`,
        cuerpo: (bienvenida
            ? `Hola ${cliente.nombre}:\n\nTu cuenta en Kozmok quedó creada. Para confirmar que este correo es tuyo, escribe este código en la tienda:\n\n${codigo}\n\n`
            : `Hola ${cliente.nombre}:\n\nEste es tu nuevo código para confirmar tu correo:\n\n${codigo}\n\n`)
            + `Vence en ${VERIF_MINUTOS} minutos. Si cerraste la página, entra aquí y escríbelo:\n${enlace}\n\n`
            + (bienvenida && cliente.codigo_socio ? `Tu código de socio del Club Kozmok es ${cliente.codigo_socio}.\n\n` : '')
            + (creadaPor
                ? `Tu cuenta la creó ${creadaPor} del equipo de Kozmok. Para elegir tu propia contraseña entra a "¿Olvidaste tu contraseña?" en ${urlPublica(req)}/recuperar.html\n\nSi no pediste esta cuenta, responde a este correo.`
                : 'Si no creaste esta cuenta, ignora este mensaje.'),
        boton: { texto: 'Confirmar mi correo', url: enlace },
    });
}

// ---------------------------------------------------------
// VERIFICACIÓN EN DOS PASOS (2FA)
//   Después de la contraseña se pide un código: de la app autenticadora o
//   uno que se manda al correo. Obligatoria en el panel (si la persona no
//   eligió, se usa el correo) y opcional en la tienda.
// ---------------------------------------------------------
const DOSF = {
    panelObligatorio: String(process.env.DOSF_PANEL_OBLIGATORIO || 'true').toLowerCase() !== 'false',
    minutosDesafio: 10,           // tiempo para escribir el código
    minutosCodigo: 10,            // vigencia del código por correo
    maxIntentos: 5,               // códigos equivocados por inicio de sesión
    maxEnvios: 5,                 // correos con código por inicio de sesión
    esperaReenvioS: 30,
};
const hashToken2fa = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const hashCodigo2fa = (desafioId, codigo) => crypto.createHash('sha256').update(`2fa:${desafioId}:${codigo}`).digest('hex');
const correoDe = (tipo, cuenta) => (tipo === 'cliente' ? cuenta.correo : cuenta.email);

// Qué método pide esta cuenta al entrar (null = no pide segundo paso).
function metodo2fa(req, tipo, cuenta) {
    let m = cuenta.dosf_metodo || null;
    if (tipo === 'usuario' && DOSF.panelObligatorio && !m) m = 'correo';
    if (m === 'app' && !cuenta.totp_secreto) m = 'correo';
    if (m === 'correo' && !correo_.configurado()) {
        // Sin correo configurado no hay cómo mandar el código: se deja entrar
        // (si no, el equipo quedaría fuera del panel) y se avisa en Seguridad.
        console.warn(`2FA por correo omitido para ${tipo} ${cuenta.id}: falta configurar SMTP en el .env`);
        seg.registrarEvento(req, { tipo: 'segundo_factor', severidad: 'media', ...(tipo === 'cliente' ? { cliente_id: cuenta.id } : { usuario_id: cuenta.id }),
            detalle: 'No se pidió el código de dos pasos porque el correo (SMTP) no está configurado' }).catch(() => {});
        return null;
    }
    return m;
}

async function mandarCodigo2fa(req, desafioId, tipo, cuenta) {
    const codigo = dosf.codigoCorreo();
    await pool.query(
        `UPDATE desafios_2fa SET codigo_hash = $2, codigo_expira = CURRENT_TIMESTAMP + ($3 || ' minutes')::interval,
             codigos_enviados = codigos_enviados + 1, ultimo_envio = CURRENT_TIMESTAMP WHERE id = $1`,
        [desafioId, hashCodigo2fa(desafioId, codigo), String(DOSF.minutosCodigo)]);
    await enviarCorreo(pool, {
        para: correoDe(tipo, cuenta), tipo: 'verificacion', cliente_id: tipo === 'cliente' ? cuenta.id : null,
        asunto: `${codigo} es tu código para entrar a Kozmok`,
        cuerpo: `Hola ${cuenta.nombre}:\n\nAlguien escribió bien tu contraseña para entrar a ${tipo === 'cliente' ? 'tu cuenta de Kozmok' : 'el panel de Kozmok'}. Para terminar de entrar, escribe este código:\n\n${codigo}\n\n`
            + `Vence en ${DOSF.minutosCodigo} minutos.\n`
            + `- Dispositivo: ${descripcionDispositivo(req.headers['user-agent'])}\n\n`
            + 'Si no fuiste tú, no compartas el código con nadie y cambia tu contraseña: alguien la conoce.',
    });
}

// La contraseña fue correcta y la cuenta pide segundo paso: se crea el
// desafío y se responde qué falta (sin abrir sesión todavía).
async function iniciarDesafio2fa(req, res, tipo, cuenta, metodo, { recordar = false } = {}) {
    const token = crypto.randomBytes(32).toString('base64url');
    const r = await pool.query(
        `INSERT INTO desafios_2fa (token_hash, tipo, sujeto_id, metodo, recordar, ip, expira)
         VALUES ($1,$2,$3,$4,$5,$6, CURRENT_TIMESTAMP + ($7 || ' minutes')::interval) RETURNING id`,
        [hashToken2fa(token), tipo, cuenta.id, metodo, !!recordar, seg.ipDe(req), String(DOSF.minutosDesafio)]);
    if (metodo === 'correo') await mandarCodigo2fa(req, r.rows[0].id, tipo, cuenta);
    res.json({
        requiere_2fa: true, desafio: token, metodo,
        correo: dosf.enmascararCorreo(correoDe(tipo, cuenta)),
        puede_correo: correo_.configurado(),
        minutos: DOSF.minutosDesafio,
    });
}

// Casilla "Mantener sesión iniciada" del login. Acepta true/false o "1"/"0";
// si no viene (Postman, scripts), se usa el valor por defecto.
function quiereRecordar(body, porDefecto) {
    const v = body && body.recordar;
    if (v === undefined || v === null || v === '') return porDefecto;
    return v === true || v === 1 || v === '1' || v === 'true' || v === 'on';
}

// Mensaje de "cuenta / IP bloqueada" con los minutos que faltan.
function respuestaBloqueo(res, bloqueo) {
    const min = seg.minutosRestantes(bloqueo.hasta);
    res.setHeader('Retry-After', String(min * 60));
    return res.status(429).json({
        message: bloqueo.tipo === 'ip'
            ? `Se detectaron demasiados intentos fallidos desde tu conexión. El acceso está bloqueado ${min} minuto(s).`
            : `Cuenta bloqueada temporalmente por demasiados intentos fallidos. Intenta de nuevo en ${min} minuto(s) o recupera tu contraseña.`,
        bloqueado: true, minutos: min,
    });
}

// Login de cliente (tienda)
const loginCliente = asyncRoute(async (req, res) => {
    const correo = seg.normalizarCorreo(req.body.correo || req.body.email);
    const password = String(req.body.password || '');
    if (!correo || !password) return res.status(400).json({ message: 'Correo y contraseña son requeridos' });
    if (!seg.correoValido(correo) || password.length > 200) return res.status(400).json({ message: 'Correo o contraseña con formato no válido' });

    const bloqueo = await seg.bloqueoActivo({ ambito: 'cliente', correo, ip: seg.ipDe(req) });
    if (bloqueo) {
        await seg.registrarIntento(req, { ambito: 'cliente', correo, exito: false, motivo: 'bloqueado' });
        return respuestaBloqueo(res, bloqueo);
    }

    const result = await pool.query('SELECT * FROM clientes WHERE LOWER(correo) = $1', [correo]);
    const cliente = result.rows[0];
    const valido = await seg.compararPassword(password, cliente && cliente.password);
    if (!valido || cliente.estado_cliente !== 'activo') {
        const r = await seg.registrarFallo(req, { ambito: 'cliente', correo, motivo: valido ? 'cuenta_inactiva' : 'credenciales' });
        if (r.bloqueo) return respuestaBloqueo(res, { tipo: r.bloqueo.tipo, hasta: new Date(Date.now() + r.bloqueo.minutos * 60000) });
        return res.status(401).json({
            message: 'Correo o contraseña incorrectos.' + (r.restantes <= 3 ? ` Te quedan ${r.restantes} intento(s) antes de que la cuenta se bloquee ${seg.CONFIG.bloqueoCuentaMin} minutos.` : ''),
            intentos_restantes: r.restantes,
        });
    }

    // Las contraseñas solo se ven al entrar: si no cumple las reglas actuales
    // (cuentas creadas antes de la política), se le pide cambiarla.
    const debil = !!seg.validarPassword(password, { correo: cliente.correo, nombre: cliente.nombre });
    await pool.query('UPDATE clientes SET password_debil = $2 WHERE id = $1', [cliente.id, debil]);
    const recordar = quiereRecordar(req.body, true);
    const m2 = metodo2fa(req, 'cliente', cliente);
    if (m2) return iniciarDesafio2fa(req, res, 'cliente', cliente, m2, { recordar });
    return abrirSesionCliente(req, res, cliente, { recordar, metodo: 'contraseña' });
});
async function abrirSesionCliente(req, res, cliente, { recordar, metodo = 'contraseña' }) {
    await seg.registrarIntento(req, { ambito: 'cliente', correo: seg.normalizarCorreo(cliente.correo), exito: true });
    await pool.query('UPDATE clientes SET ultimo_login = CURRENT_TIMESTAMP WHERE id = $1', [cliente.id]);
    const s = await seg.crearSesion(req, res, 'cliente', cliente.id, { recordar, metodo });
    const datos = (await pool.query(`SELECT ${CAMPOS_CLIENTE} FROM clientes WHERE id = $1`, [cliente.id])).rows[0];
    // El token va en la cookie HttpOnly. Solo se devuelve en el cuerpo si
    // lo pide un cliente de API (Postman, pruebas): { "modo": "token" }.
    res.json({ success: true, cliente: datos, expira: s.expira, ...(req.body.modo === 'token' ? { token: s.token } : {}) });
}

// Registro de cliente: correo único y contraseña fuerte cifrada con bcrypt.
// ---------------------------------------------------------
// REGISTRO CON CORREO CONFIRMADO PRIMERO (sin revelar si ya hay cuenta)
// ---------------------------------------------------------
const hashRegistro = (token, codigo) => crypto.createHash('sha256').update(`reg:${token}:${codigo}`).digest('hex');
async function registroPendiente(req, res, { b, nombre, correo, password }) {
    // bcrypt en los dos casos: que no se note por el tiempo de respuesta.
    const hash = await seg.hashPassword(password);
    // Mismo correo u otra forma de escribir la misma bandeja (puntos, +algo).
    const existe = (await pool.query('SELECT id, nombre, correo FROM clientes WHERE fn_bandeja_correo(correo) = fn_bandeja_correo($1) ORDER BY id LIMIT 1', [correo])).rows[0];
    const alias = !!existe && seg.normalizarCorreo(existe.correo) !== correo;
    const token = crypto.randomBytes(24).toString('base64url');
    const codigo = nuevoCodigoVerificacion();
    const txt = (v, n) => (v ? String(v).trim().slice(0, n) || null : null);
    const datos = existe ? {} : { nombre: nombre.slice(0, 150), hash, telefono: txt(b.telefono, 30), empresa: txt(b.empresa, 150), ciudad: txt(b.ciudad, 100),
        estado: txt(b.estado, 100), direccion: txt(b.direccion, 200), codigo_postal: txt(b.codigo_postal, 15),
        boletin: b.boletin === true || b.boletin === 'true' || b.boletin === 1, recordar: quiereRecordar(b, true) };
    // Un registro pendiente por correo (el nuevo reemplaza al anterior).
    const previo = (await pool.query(`SELECT existe, EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - enviado))::int AS hace FROM registros_pendientes
                                       WHERE fn_bandeja_correo(correo) = fn_bandeja_correo($1) ORDER BY id DESC LIMIT 1`, [correo])).rows[0];
    await pool.query('DELETE FROM registros_pendientes WHERE fn_bandeja_correo(correo) = fn_bandeja_correo($1) OR expira < CURRENT_TIMESTAMP', [correo]);
    await pool.query(`INSERT INTO registros_pendientes (token_hash, correo, datos, codigo_hash, existe, expira)
                      VALUES ($1,$2,$3,$4,$5, CURRENT_TIMESTAMP + ($6 || ' minutes')::interval)`,
        [seg.sha256(token), correo, JSON.stringify(datos), existe ? crypto.randomBytes(32).toString('hex') : hashRegistro(token, codigo), !!existe, String(VERIF_MINUTOS)]);
    if (existe) {
        // Al dueño, como mucho un aviso cada 30 min (que no lo llenen de correos).
        if (!previo || !previo.existe || previo.hace > 1800) {
            await enviarCorreo(pool, { para: existe.correo, tipo: 'seguridad', cliente_id: existe.id,
                asunto: 'Alguien intentó crear una cuenta con tu correo',
                cuerpo: `Hola ${existe.nombre}:

${alias ? `Alguien intentó crear una cuenta nueva en Kozmok con ${correo}, que es otra forma de escribir tu correo (llega a tu misma bandeja). Como ya tienes una cuenta, no se creó nada y tu cuenta sigue igual.` : 'Alguien intentó crear una cuenta nueva en Kozmok con este correo, pero ya tienes una. No se creó nada y tu cuenta sigue igual.'}

Si fuiste tú, inicia sesión; si no recuerdas tu contraseña, usa "¿Olvidaste tu contraseña?".

${urlPublica(req)}/login.html

Si no fuiste tú, no tienes que hacer nada.`,
                boton: { texto: 'Iniciar sesión', url: `${urlPublica(req)}/login.html` } });
        }
        if (alias) await seg.registrarEvento(req, { tipo: 'registro_alias_correo', severidad: 'media', cliente_id: existe.id,
            detalle: `Intento de crear otra cuenta con ${correo}, que llega a la misma bandeja que ${existe.correo}; no se creó y se respondió igual que a uno nuevo`,
            datos: { cambio: { correo_escrito: correo, cuenta_existente: existe.correo },
                     veredicto: { normal: false, explicacion: 'Gmail ignora los puntos y lo que va después de "+", así que las dos direcciones son la misma bandeja. Es la forma típica de abrir varias cuentas para juntar cupones de bienvenida. No se creó la cuenta y al dueño le llegó un aviso.' } } });
        else await seg.registrarEvento(req, { tipo: 'registro_correo_existente', severidad: 'baja', cliente_id: existe.id,
            detalle: `Intento de crear una cuenta con un correo que ya tiene cuenta (${correo}); se respondió igual que a uno nuevo`,
            datos: { veredicto: { normal: true, explicacion: 'Puede ser el dueño que olvidó que ya tenía cuenta, o alguien probando qué correos están registrados. La respuesta fue la misma que para un correo nuevo, así que no pudo averiguarlo; al dueño le llegó un aviso.' } } });
    } else {
        await enviarCorreo(pool, { para: correo, tipo: 'registro',
            asunto: `Tu código para crear tu cuenta en Kozmok es ${codigo}`,
            cuerpo: `Hola ${nombre}:

Para terminar de crear tu cuenta en Kozmok, escribe este código en la tienda:

${codigo}

Vence en ${VERIF_MINUTOS} minutos. Si no fuiste tú, ignora este mensaje: no se creará ninguna cuenta.` });
    }
    res.status(202).json({ success: true, pendiente: true, registro: token, correo,
        message: `Te enviamos un código de 6 dígitos a ${correo}. Escríbelo para terminar de crear tu cuenta.` });
}

app.post('/api/auth/registro/confirmar', limiteAuth, asyncRoute(async (req, res) => {
    const token = String((req.body || {}).registro || '').slice(0, 100);
    const codigo = String((req.body || {}).codigo || '').replace(/\D/g, '');
    const p = (await pool.query('SELECT *, expira < CURRENT_TIMESTAMP AS vencido FROM registros_pendientes WHERE token_hash = $1', [seg.sha256(token)])).rows[0];
    if (!p || p.vencido) return res.status(400).json({ message: 'El código ya venció. Vuelve a llenar el registro.', vencido: true });
    if (codigo.length !== 6) return res.status(400).json({ message: 'Escribe los 6 dígitos del código' });
    if (p.intentos >= VERIF_MAX_INTENTOS) return res.status(429).json({ message: 'Demasiados intentos. Pide un código nuevo.', vencido: true });
    const ok = !p.existe && crypto.timingSafeEqual(Buffer.from(hashRegistro(token, codigo)), Buffer.from(p.codigo_hash));
    if (!ok) {
        const n = p.intentos + 1;
        await pool.query('UPDATE registros_pendientes SET intentos = $2 WHERE id = $1', [p.id, n]);
        const quedan = VERIF_MAX_INTENTOS - n;
        return res.status(400).json({ message: quedan > 0 ? `El código no coincide. Te quedan ${quedan} intento(s).` : 'El código no coincide. Pide uno nuevo.', vencido: quedan <= 0 });
    }
    // Se borra antes de crear (si llegan dos confirmaciones juntas, una sola crea).
    const borrado = await pool.query('DELETE FROM registros_pendientes WHERE id = $1 RETURNING id', [p.id]);
    if (!borrado.rows.length) return res.status(409).json({ message: 'Este registro ya se confirmó. Inicia sesión.' });
    const ya = await pool.query('SELECT 1 FROM clientes WHERE fn_bandeja_correo(correo) = fn_bandeja_correo($1)', [p.correo]);
    if (ya.rows.length) return res.status(409).json({ message: 'Ese correo ya tiene cuenta. Inicia sesión o recupera tu contraseña.' });
    const d = p.datos;
    const cliente = await crearCuentaCliente(req, { ...d, correo: p.correo, verificado: true });
    await seg.registrarIntento(req, { ambito: 'cliente', correo: p.correo, exito: true, motivo: 'registro' });
    const cupon = await cupones.darBienvenida(pool, cliente.id, { base: urlPublica(req) }).catch(() => null);
    const s = await seg.crearSesion(req, res, 'cliente', cliente.id, { recordar: !!d.recordar, metodo: 'registro de cuenta (correo confirmado)' });
    res.status(201).json({ success: true, cliente, expira: s.expira, recordar: !!d.recordar,
        cupon_bienvenida: cupon ? { codigo: cupon.codigo, beneficio: cupones.beneficio(cupon) } : null });
}));

app.post('/api/auth/registro/reenviar', limiteAuth, asyncRoute(async (req, res) => {
    const token = String((req.body || {}).registro || '').slice(0, 100);
    const p = (await pool.query(`SELECT *, expira < CURRENT_TIMESTAMP AS vencido, EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - enviado))::int AS hace
                                 FROM registros_pendientes WHERE token_hash = $1`, [seg.sha256(token)])).rows[0];
    if (!p || p.vencido) return res.status(400).json({ message: 'El registro ya venció. Vuelve a llenarlo.', vencido: true });
    if (p.hace < VERIF_ESPERA_REENVIO_S) return res.status(429).json({ message: `Espera ${VERIF_ESPERA_REENVIO_S - p.hace} segundos para pedir otro código.`, espera: VERIF_ESPERA_REENVIO_S - p.hace });
    const codigo = nuevoCodigoVerificacion();
    // Con un correo que ya tenía cuenta no se manda nada (pero se responde igual).
    await pool.query(`UPDATE registros_pendientes SET enviado = CURRENT_TIMESTAMP, intentos = 0, expira = CURRENT_TIMESTAMP + ($3 || ' minutes')::interval,
                      codigo_hash = CASE WHEN existe THEN codigo_hash ELSE $2 END WHERE id = $1`, [p.id, hashRegistro(token, codigo), String(VERIF_MINUTOS)]);
    if (!p.existe) await enviarCorreo(pool, { para: p.correo, tipo: 'registro', asunto: `Tu código para crear tu cuenta en Kozmok es ${codigo}`,
        cuerpo: `Hola ${p.datos.nombre || ''}:

Este es tu nuevo código para terminar de crear tu cuenta:

${codigo}

Vence en ${VERIF_MINUTOS} minutos.` });
    res.json({ success: true, message: `Te enviamos un código nuevo a ${p.correo}.`, espera: VERIF_ESPERA_REENVIO_S });
}));

// Crea la cuenta (con o sin el correo confirmado) y manda la bienvenida.
async function crearCuentaCliente(req, d) {
    let codigoSocio;
    for (let intento = 0; intento < 5; intento++) {
        codigoSocio = generarCodigoSocio();
        const dup = await pool.query('SELECT 1 FROM clientes WHERE codigo_socio = $1', [codigoSocio]);
        if (dup.rows.length === 0) break;
    }
    const db = await pool.connect();
    let cliente;
    try {
        await db.query('BEGIN');
        cliente = (await db.query(
            `INSERT INTO clientes (nombre, correo, password, telefono, empresa, ciudad, estado, direccion, codigo_postal, codigo_socio, estado_cliente, etapa_crm, correo_verificado)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'activo','Prospecto',$11) RETURNING ${CAMPOS_CLIENTE}`,
            [d.nombre, d.correo, d.hash, d.telefono || null, d.empresa || null, d.ciudad || null, d.estado || null, d.direccion || null, d.codigo_postal || null, codigoSocio, !!d.verificado])).rows[0];
        await db.query('INSERT INTO metricas_clientes (cliente_id) VALUES ($1) ON CONFLICT (cliente_id) DO NOTHING', [cliente.id]);
        if (d.boletin) await db.query(`UPDATE clientes SET preferencias = COALESCE(preferencias, '{}'::jsonb) || '{"boletin":true,"ofertas":true,"stock_favoritos":true}'::jsonb WHERE id = $1`, [cliente.id]);
        await enviarCorreo(db, { para: d.correo, tipo: 'registro', cliente_id: cliente.id, asunto: '¡Bienvenido a Kozmok!',
            cuerpo: `Hola ${d.nombre}:

Tu cuenta en Kozmok quedó creada con este correo. Ya puedes comprar, guardar tus favoritos, seguir tus pedidos y juntar puntos del Club Kozmok.

Tu código de socio es ${codigoSocio}. Lo encuentras también en tu tarjeta virtual dentro de tu cuenta.

Si no creaste esta cuenta, escríbenos.`,
            boton: { texto: 'Ir a mi cuenta', url: `${urlPublica(req)}/perfil.html` } });
        await db.query('COMMIT');
    } catch (e) { await db.query('ROLLBACK'); throw e; } finally { db.release(); }
    return cliente;
}

const registrarCliente = asyncRoute(async (req, res) => {
    const b = req.body || {};
    const nombre = String(b.nombre || '').trim();
    const correo = seg.normalizarCorreo(b.correo || b.email);
    const password = String(b.password || '');
    if (!nombre || !correo || !password) return res.status(400).json({ message: 'Nombre, correo y contraseña son obligatorios' });
    if (!seg.nombreValido(nombre)) return res.status(400).json({ message: 'Escribe tu nombre solo con letras (2 a 150 caracteres)' });
    if (!seg.correoValido(correo)) return res.status(400).json({ message: 'El correo no tiene un formato válido' });
    // Cualquier terminación vale, siempre que el dominio exista y reciba correo.
    const dom = await correo_.dominioRecibeCorreo(correo);
    if (!dom.ok) return res.status(400).json({ message: dom.motivo, sugerencia: dom.sugerencia || null, campo: 'correo' });
    if (!seg.telefonoValido(b.telefono)) return res.status(400).json({ message: 'El teléfono no es válido' });
    const errPass = seg.validarPassword(password, { correo, nombre });
    if (errPass) return res.status(400).json({ message: errPass });

    // Con Gmail: la cuenta se crea hasta confirmar el código. La respuesta es
    // la MISMA exista o no una cuenta con ese correo (no se puede averiguar
    // qué correos son clientes); al dueño le llega un aviso.
    if (correo_.configurado()) return registroPendiente(req, res, { b, nombre, correo, password });

    // Sin Gmail no hay forma de comprobar el correo: se crea de una vez.
    const existe = await pool.query('SELECT id FROM clientes WHERE fn_bandeja_correo(correo) = fn_bandeja_correo($1)', [correo]);
    if (existe.rows.length > 0) return res.status(409).json({ message: 'Este correo (u otra forma de escribirlo) ya está registrado. Inicia sesión o recupera tu contraseña.' });

    const hash = await seg.hashPassword(password);
    // Código de socio único (reintenta si choca con uno existente)
    let codigoSocio;
    for (let intento = 0; intento < 5; intento++) {
        codigoSocio = generarCodigoSocio();
        const dup = await pool.query('SELECT 1 FROM clientes WHERE codigo_socio = $1', [codigoSocio]);
        if (dup.rows.length === 0) break;
    }
    const txt = (v, n) => (v ? String(v).trim().slice(0, n) || null : null);
    const db = await pool.connect();
    let cliente;
    try {
        await db.query('BEGIN');
        const result = await db.query(
            `INSERT INTO clientes (nombre, correo, password, telefono, empresa, ciudad, estado, direccion, codigo_postal, codigo_socio, estado_cliente, etapa_crm, correo_verificado)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'activo','Prospecto',$11)
             RETURNING ${CAMPOS_CLIENTE}`,
            [nombre.slice(0, 150), correo, hash, txt(b.telefono, 30), txt(b.empresa, 150), txt(b.ciudad, 100), txt(b.estado, 100),
                txt(b.direccion, 200), txt(b.codigo_postal, 15), codigoSocio, !correo_.configurado()]
        );
        cliente = result.rows[0];
        await db.query('INSERT INTO metricas_clientes (cliente_id) VALUES ($1) ON CONFLICT (cliente_id) DO NOTHING', [cliente.id]);
        // Casilla "Quiero recibir promociones y avisos de mis favoritos"
        if (b.boletin === true || b.boletin === 'true' || b.boletin === 1) {
            await db.query(`UPDATE clientes SET preferencias = COALESCE(preferencias, '{}'::jsonb) || '{"boletin":true,"ofertas":true,"stock_favoritos":true}'::jsonb WHERE id = $1`, [cliente.id]);
        }
        if (correo_.configurado()) {
            // Bienvenida + código para confirmar que el correo es suyo
            await enviarCodigoVerificacion(db, req, cliente, { bienvenida: true });
        } else {
            await enviarCorreo(db, {
                para: correo, tipo: 'registro', cliente_id: cliente.id,
                asunto: '¡Bienvenido a Kozmok!',
                cuerpo: `Hola ${nombre}:\n\nTu cuenta en Kozmok quedó creada con este correo. Ya puedes comprar, guardar tus favoritos, seguir tus pedidos y juntar puntos del Club Kozmok.\n\nTu código de socio es ${codigoSocio}. Lo encuentras también en tu tarjeta virtual dentro de tu cuenta.\n\nSi no creaste esta cuenta, ignora este mensaje o escríbenos.`,
                boton: { texto: 'Ir a mi cuenta', url: `${urlPublica(req)}/perfil.html` },
            });
        }
        await db.query('COMMIT');
    } catch (e) { await db.query('ROLLBACK'); throw e; } finally { db.release(); }

    await seg.registrarIntento(req, { ambito: 'cliente', correo, exito: true, motivo: 'registro' });
    // Sin Gmail la cuenta queda confirmada desde ya: el cupón de bienvenida se da ahora.
    if (cliente.correo_verificado !== false) await cupones.darBienvenida(pool, cliente.id, { base: urlPublica(req) }).catch(() => null);
    const s = await seg.crearSesion(req, res, 'cliente', cliente.id, { recordar: quiereRecordar(b, true), metodo: 'registro de cuenta' });
    res.status(201).json({ success: true, cliente, expira: s.expira, ...(b.modo === 'token' ? { token: s.token } : {}) });
});

// Login de usuario interno (admin / ventas / logística). Responde también
// con los permisos del rol para armar el menú dinámico.
const loginUsuario = asyncRoute(async (req, res) => {
    const email = seg.normalizarCorreo(req.body.email || req.body.correo);
    const password = String(req.body.password || '');
    if (!email || !password) return res.status(400).json({ message: 'Email y contraseña son requeridos' });
    if (!seg.correoValido(email) || password.length > 200) return res.status(400).json({ message: 'Credenciales con formato no válido' });

    const bloqueo = await seg.bloqueoActivo({ ambito: 'usuario', correo: email, ip: seg.ipDe(req) });
    if (bloqueo) {
        await seg.registrarIntento(req, { ambito: 'usuario', correo: email, exito: false, motivo: 'bloqueado' });
        return respuestaBloqueo(res, bloqueo);
    }

    const result = await pool.query('SELECT * FROM usuarios WHERE LOWER(email) = $1', [email]);
    const usuario = result.rows[0];
    const valido = await seg.compararPassword(password, usuario && usuario.password_hash);
    if (!valido || !usuario.activo) {
        const r = await seg.registrarFallo(req, { ambito: 'usuario', correo: email, motivo: valido ? 'cuenta_inactiva' : 'credenciales' });
        if (r.bloqueo) return respuestaBloqueo(res, { tipo: r.bloqueo.tipo, hasta: new Date(Date.now() + r.bloqueo.minutos * 60000) });
        return res.status(401).json({
            message: 'Credenciales incorrectas.' + (r.restantes <= 3 ? ` Quedan ${r.restantes} intento(s) antes del bloqueo.` : ''),
            intentos_restantes: r.restantes,
        });
    }

    // Débil = no cumple la política, o es una contraseña que alguien más
    // conoce (la inicial del admin o la que puso quien dio de alta la cuenta).
    const debil = !!seg.validarPassword(password, { correo: usuario.email, nombre: usuario.nombre }) || !!usuario.cambiar_password;
    await pool.query('UPDATE usuarios SET password_debil = $2 WHERE id = $1', [usuario.id, debil]);
    const m2 = metodo2fa(req, 'usuario', usuario);
    if (m2) return iniciarDesafio2fa(req, res, 'usuario', usuario, m2);
    return abrirSesionUsuario(req, res, { ...usuario, password_debil: debil });
});
async function abrirSesionUsuario(req, res, usuario, metodo = 'contraseña') {
    await seg.registrarIntento(req, { ambito: 'usuario', correo: seg.normalizarCorreo(usuario.email), exito: true });
    await pool.query('UPDATE usuarios SET ultimo_login = CURRENT_TIMESTAMP WHERE id = $1', [usuario.id]);
    // El panel nunca recuerda la sesión: se cierra al cerrar el navegador
    // (y a las 8 h o tras 2 h sin uso).
    const s = await seg.crearSesion(req, res, 'usuario', usuario.id, { recordar: false, metodo });
    const datos = { id: usuario.id, nombre: usuario.nombre, email: usuario.email, telefono: usuario.telefono, rol: usuario.rol, activo: usuario.activo, password_debil: !!usuario.password_debil };
    res.json({ success: true, usuario: datos, permisos: PERMISOS[usuario.rol] || [], expira: s.expira, ...(req.body.modo === 'token' ? { token: s.token } : {}) });
}

// Segundo paso del inicio de sesión: código de la app o del correo.
app.post('/api/auth/2fa/verificar', limiteAuth, asyncRoute(async (req, res) => {
    const token = String(req.body.desafio || '');
    const codigo = dosf.limpiarCodigo(req.body.codigo);
    if (!token || token.length > 100) return res.status(400).json({ message: 'Vuelve a iniciar sesión', reiniciar: true });
    if (codigo.length !== dosf.DIGITOS) return res.status(400).json({ message: `Escribe el código de ${dosf.DIGITOS} dígitos` });
    const db = await pool.connect();
    let d, cuenta;
    try {
        await db.query('BEGIN');
        d = (await db.query(
            `SELECT *, COALESCE(codigo_expira > CURRENT_TIMESTAMP, FALSE) AS codigo_vigente FROM desafios_2fa
             WHERE token_hash = $1 AND NOT usado AND expira > CURRENT_TIMESTAMP FOR UPDATE`, [hashToken2fa(token)])).rows[0];
        if (!d) { await db.query('ROLLBACK'); return res.status(410).json({ message: 'El tiempo para escribir el código terminó. Vuelve a iniciar sesión.', reiniciar: true }); }
        cuenta = (await db.query(d.tipo === 'cliente' ? 'SELECT * FROM clientes WHERE id = $1' : 'SELECT * FROM usuarios WHERE id = $1', [d.sujeto_id])).rows[0];
        const activa = cuenta && (d.tipo === 'cliente' ? cuenta.estado_cliente === 'activo' : cuenta.activo);
        if (!activa) {
            await db.query('UPDATE desafios_2fa SET usado = TRUE WHERE id = $1', [d.id]);
            await db.query('COMMIT');
            return res.status(403).json({ message: 'La cuenta no está activa', reiniciar: true });
        }
        // Vale el de la app o, si se mandó uno, el del correo.
        let pasoApp = null;
        if (cuenta.dosf_metodo === 'app' && cuenta.totp_secreto) pasoApp = dosf.verificarTOTP(cuenta.totp_secreto, codigo, { ultimoPaso: cuenta.totp_ultimo_paso });
        const okCorreo = !!(d.codigo_hash && d.codigo_vigente && d.codigo_hash === hashCodigo2fa(d.id, codigo));
        if (pasoApp === null && !okCorreo) {
            const intentos = d.intentos + 1;
            const agotado = intentos >= DOSF.maxIntentos;
            await db.query('UPDATE desafios_2fa SET intentos = $2, usado = $3 WHERE id = $1', [d.id, intentos, agotado]);
            await db.query('COMMIT');
            // Cuenta como contraseña equivocada para el bloqueo de la cuenta.
            const r = await seg.registrarFallo(req, { ambito: d.tipo, correo: seg.normalizarCorreo(correoDe(d.tipo, cuenta)), motivo: 'credenciales' });
            if (r.bloqueo) return respuestaBloqueo(res, { tipo: r.bloqueo.tipo, hasta: new Date(Date.now() + r.bloqueo.minutos * 60000) });
            if (agotado) return res.status(401).json({ message: 'Demasiados códigos equivocados. Vuelve a iniciar sesión.', reiniciar: true });
            return res.status(401).json({ message: `Código incorrecto o vencido. Te quedan ${DOSF.maxIntentos - intentos} intento(s).`, intentos_restantes: DOSF.maxIntentos - intentos });
        }
        await db.query('UPDATE desafios_2fa SET usado = TRUE WHERE id = $1', [d.id]);
        var via2fa = `contraseña + dos pasos (${pasoApp !== null ? 'app' : 'código por correo'})`;
        if (pasoApp !== null) await db.query(`UPDATE ${d.tipo === 'cliente' ? 'clientes' : 'usuarios'} SET totp_ultimo_paso = $2 WHERE id = $1`, [cuenta.id, pasoApp]);
        await db.query('COMMIT');
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; } finally { db.release(); }
    return d.tipo === 'cliente' ? abrirSesionCliente(req, res, cuenta, { recordar: d.recordar, metodo: via2fa }) : abrirSesionUsuario(req, res, cuenta, via2fa);
}));

// Manda (o vuelve a mandar) el código al correo. También sirve cuando la
// persona usa la app pero no la tiene a la mano.
app.post('/api/auth/2fa/correo', limiteAuth, asyncRoute(async (req, res) => {
    const token = String(req.body.desafio || '');
    if (!correo_.configurado()) return res.status(503).json({ message: 'Por ahora no se pueden mandar códigos por correo.' });
    const d = (await pool.query(
        `SELECT *, EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - ultimo_envio))::int AS hace FROM desafios_2fa
         WHERE token_hash = $1 AND NOT usado AND expira > CURRENT_TIMESTAMP`, [hashToken2fa(token)])).rows[0];
    if (!d) return res.status(410).json({ message: 'El tiempo para escribir el código terminó. Vuelve a iniciar sesión.', reiniciar: true });
    if (d.codigos_enviados >= DOSF.maxEnvios) return res.status(429).json({ message: 'Ya mandamos varios códigos. Revisa tu correo (también la carpeta de spam) o vuelve a iniciar sesión más tarde.' });
    if (d.hace !== null && d.hace < DOSF.esperaReenvioS) return res.status(429).json({ message: `Espera ${DOSF.esperaReenvioS - d.hace} segundos para pedir otro código.`, espera: DOSF.esperaReenvioS - d.hace });
    const cuenta = (await pool.query(d.tipo === 'cliente' ? 'SELECT * FROM clientes WHERE id = $1' : 'SELECT * FROM usuarios WHERE id = $1', [d.sujeto_id])).rows[0];
    if (!cuenta) return res.status(410).json({ message: 'Vuelve a iniciar sesión.', reiniciar: true });
    await mandarCodigo2fa(req, d.id, d.tipo, cuenta);
    res.json({ message: `Te mandamos un código a ${dosf.enmascararCorreo(correoDe(d.tipo, cuenta))}`, espera: DOSF.esperaReenvioS });
}));

app.post('/api/auth/login-cliente', limiteAuth, captchaMw, loginCliente);

// =========================================================
// INICIAR SESIÓN CON QR (solo tienda)
// 1. La computadora pide un QR (POST /api/auth/qr): recibe el código que va
//    en el QR, un secreto que solo ella conoce y dos dígitos para mostrar.
// 2. Un celular con la sesión iniciada abre el QR (qr.html), ve desde qué
//    navegador se pide y elige el número que aparece en la computadora.
//    Si elige otro, el QR se cancela (así no sirve que alguien te mande su
//    QR para que lo apruebes sin ver su pantalla).
// 3. La computadora pregunta cada 2 s (POST /api/auth/qr/estado, con el
//    secreto) y, aprobado, recibe su propia sesión. Un QR vence en 2 min y
//    sirve una sola vez.
// =========================================================
const QR_SEGUNDOS = 120;
const limiteQrEstado = seg.limitador({ nombre: 'qr-estado', ventanaMs: 60000, max: 60 });
// Dirección que abre el celular: la de la tienda, salvo que la computadora
// esté en localhost (el celular no llega ahí): entonces kozmok.local o la IP.
function baseParaCelular(req) {
    const base = (process.env.URL_PUBLICA || '').trim().replace(/\/+$/, '');
    if (/^https?:\/\/[^\s/]+/.test(base)) return base;
    // La dirección donde los celulares ya tienen sesión (ver HOST_CELULAR).
    // Si era una IP que esta computadora ya no tiene (cambió de red), no sirve.
    if (/^https?:\/\//.test(HOST_CELULAR.host)) {
        const nombre = new URL(HOST_CELULAR.host).hostname;
        const esIp = /^\d+\.\d+\.\d+\.\d+$/.test(nombre);
        if (!esIp || ipsDeRed().some((i) => i.ip === nombre)) return HOST_CELULAR.host;
    }
    const host = String(req.hostname || '').toLowerCase();
    if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
        if (MDNS_NOMBRE) return origenDe(MDNS_NOMBRE);
        const ip = ipsDeRed()[0];
        if (ip) return origenDe(ip.ip);
    }
    return urlPublica(req);
}
const qrPorCodigo = (codigo) => pool.query('SELECT *, expira < CURRENT_TIMESTAMP AS vencido FROM qr_login WHERE codigo_hash = $1',
    [seg.sha256(String(codigo || '').slice(0, 100))]).then((r) => r.rows[0]);

app.post('/api/auth/qr', limiteAuth, asyncRoute(async (req, res) => {
    const codigo = crypto.randomBytes(24).toString('base64url');
    const secreto = crypto.randomBytes(24).toString('base64url');
    const digitos = String(crypto.randomInt(10, 100));
    await pool.query(
        `INSERT INTO qr_login (codigo_hash, secreto_hash, digitos, recordar, ip_pide, ua_pide, expira)
         VALUES ($1,$2,$3,$4,$5,$6, CURRENT_TIMESTAMP + make_interval(secs => $7))`,
        [seg.sha256(codigo), seg.sha256(secreto), digitos, quiereRecordar(req.body || {}, true), seg.ipDe(req), String(seg.uaDe(req) || '').slice(0, 300), QR_SEGUNDOS]);
    res.json({ codigo, secreto, digitos, url: `${baseParaCelular(req)}/qr.html?c=${codigo}`, expira_en: QR_SEGUNDOS });
}));

app.post('/api/auth/qr/estado', limiteQrEstado, asyncRoute(async (req, res) => {
    const q = await qrPorCodigo(req.body && req.body.codigo);
    if (!q || q.secreto_hash !== seg.sha256(String(req.body.secreto || ''))) return res.status(404).json({ message: 'Este QR ya no existe. Genera otro.' });
    if (q.estado === 'aprobado') {
        // Se marca como usado antes de abrir la sesión: si llegan dos
        // consultas juntas, solo una la recibe.
        const u = await pool.query("UPDATE qr_login SET estado = 'usado' WHERE id = $1 AND estado = 'aprobado' RETURNING id", [q.id]);
        if (!u.rows.length) return res.json({ estado: 'usado' });
        const cliente = (await pool.query("SELECT * FROM clientes WHERE id = $1 AND estado_cliente = 'activo'", [q.cliente_id])).rows[0];
        if (!cliente) return res.status(403).json({ message: 'La cuenta no está activa.' });
        await seg.registrarIntento(req, { ambito: 'cliente', correo: seg.normalizarCorreo(cliente.correo), exito: true, motivo: 'qr' });
        await pool.query('UPDATE clientes SET ultimo_login = CURRENT_TIMESTAMP WHERE id = $1', [cliente.id]);
        const s = await seg.crearSesion(req, res, 'cliente', cliente.id, { recordar: q.recordar, metodo: 'QR aprobado desde el celular' });
        // Detalle completo del inicio con QR: qué computadora lo pidió y qué
        // celular lo aprobó. Es normal si la computadora que recibe la sesión
        // es la misma que pidió el QR.
        const misma = q.ip_pide === seg.ipDe(req);
        await seg.registrarEvento(req, { tipo: 'sesion_qr', severidad: misma ? 'info' : 'media', cliente_id: cliente.id,
            detalle: `Inicio de sesión con QR: pedido desde ${q.ip_pide}, aprobado desde el celular ${q.ip_aprueba || '?'}`,
            datos: { veredicto: { normal: misma, explicacion: misma
                ? 'La sesión la recibió la misma computadora que mostró el QR, después de que el celular con sesión eligió el número correcto.'
                : 'La sesión la recibió una conexión distinta a la que pidió el QR. Puede ser un cambio de red a media espera; si no, revísalo.' },
                qr: { pedido_desde_ip: q.ip_pide, pedido_desde_red: seg.redDe(q.ip_pide), pedido_con: seg.describirUA(q.ua_pide).texto,
                    aprobado_desde_ip: q.ip_aprueba, aprobado_desde_red: seg.redDe(q.ip_aprueba), aprobado_con: seg.describirUA(q.ua_aprueba).texto,
                    pedido: q.creado, aprobado: q.resuelto, mantener_sesion: q.recordar, sesion_nueva: s.id } } });
        const datos = (await pool.query(`SELECT ${CAMPOS_CLIENTE} FROM clientes WHERE id = $1`, [cliente.id])).rows[0];
        return res.json({ estado: 'aprobado', cliente: datos, expira: s.expira, recordar: q.recordar });
    }
    if (['pendiente', 'escaneado'].includes(q.estado) && q.vencido) return res.json({ estado: 'vencido' });
    res.json({ estado: q.estado });
}));

// Celular: qué computadora pide entrar. El primer celular que lo abre se
// queda con el QR; otro ya no puede aprobarlo.
app.get('/api/auth/qr/info', requireCliente, asyncRoute(async (req, res) => {
    const q = await qrPorCodigo(req.query.c);
    if (!q || q.vencido || !['pendiente', 'escaneado'].includes(q.estado)) return res.status(410).json({ message: 'Este QR ya venció o ya se usó. Genera otro en la computadora.' });
    if (q.cliente_id && q.cliente_id !== req.cliente.id) return res.status(409).json({ message: 'Este QR ya lo abrió otra cuenta. Genera otro en la computadora.' });
    await pool.query("UPDATE qr_login SET estado = 'escaneado', cliente_id = $2 WHERE id = $1 AND estado = 'pendiente'", [q.id, req.cliente.id]);
    // Tres números para elegir: el correcto y dos distintos, en orden al azar.
    const opciones = new Set([q.digitos]);
    while (opciones.size < 3) opciones.add(String(crypto.randomInt(10, 100)));
    const lista = [...opciones];
    for (let i = lista.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [lista[i], lista[j]] = [lista[j], lista[i]]; }
    const nav = navegadorDeTicket(q.ua_pide);
    res.json({ navegador: nav.navegador || 'Navegador desconocido', dispositivo: nav.dispositivo || '', ip: q.ip_pide,
        misma_red: !!q.ip_pide && q.ip_pide === seg.ipDe(req), opciones: lista,
        expira_en: Math.max(0, Math.round((new Date(q.expira) - Date.now()) / 1000)) });
}));
app.post('/api/auth/qr/aprobar', requireCliente, asyncRoute(async (req, res) => {
    const q = await qrPorCodigo(req.body && req.body.c);
    if (!q || q.vencido || q.estado !== 'escaneado' || q.cliente_id !== req.cliente.id) return res.status(410).json({ message: 'Este QR ya venció o ya se usó. Genera otro en la computadora.' });
    if (String(req.body.digitos || '') !== q.digitos) {
        await pool.query("UPDATE qr_login SET estado = 'rechazado', resuelto = CURRENT_TIMESTAMP WHERE id = $1", [q.id]);
        await seg.registrarEvento(req, { tipo: 'qr_numero_erroneo', severidad: 'media', cliente_id: req.cliente.id, detalle: `QR para entrar desde ${q.ip_pide}: se eligió un número que no coincide`,
            datos: { veredicto: { normal: false, explicacion: 'El celular eligió un número distinto al de la pantalla que pidió el QR: puede ser un error al tocar o que alguien le pasó su QR. Se canceló y nadie entró.' },
                qr: { pedido_desde_ip: q.ip_pide, pedido_desde_red: seg.redDe(q.ip_pide), pedido_con: seg.describirUA(q.ua_pide).texto, pedido: q.creado } } });
        return res.status(400).json({ message: 'El número no coincide con el de la computadora. Por seguridad cancelamos este QR: genera otro y elige el número que ves en esa pantalla.' });
    }
    const u = await pool.query("UPDATE qr_login SET estado = 'aprobado', ip_aprueba = $2, ua_aprueba = $3, resuelto = CURRENT_TIMESTAMP WHERE id = $1 AND estado = 'escaneado' RETURNING id", [q.id, seg.ipDe(req), seg.uaDe(req)]);
    if (!u.rows.length) return res.status(410).json({ message: 'Este QR ya se usó.' });
    await seg.registrarEvento(req, { tipo: 'qr_aprobado', severidad: 'info', cliente_id: req.cliente.id, detalle: `Inicio de sesión con QR aprobado desde el celular para ${q.ip_pide}`,
        datos: { veredicto: { normal: true, explicacion: 'Un celular con la sesión abierta escaneó el QR y eligió el número correcto.' },
            qr: { pedido_desde_ip: q.ip_pide, pedido_desde_red: seg.redDe(q.ip_pide), pedido_con: seg.describirUA(q.ua_pide).texto, pedido: q.creado } } });
    res.json({ message: 'Listo: la computadora ya entró a tu cuenta.' });
}));
app.post('/api/auth/qr/rechazar', requireCliente, asyncRoute(async (req, res) => {
    const q = await qrPorCodigo(req.body && req.body.c);
    if (!q || !['pendiente', 'escaneado'].includes(q.estado) || (q.cliente_id && q.cliente_id !== req.cliente.id)) return res.json({ message: 'Cancelado.' });
    await pool.query("UPDATE qr_login SET estado = 'rechazado', cliente_id = $2, resuelto = CURRENT_TIMESTAMP WHERE id = $1", [q.id, req.cliente.id]);
    await seg.registrarEvento(req, { tipo: 'qr_rechazado', severidad: 'media', cliente_id: req.cliente.id, detalle: `El cliente dijo "No fui yo" a un QR pedido desde ${q.ip_pide}`,
        datos: { veredicto: { normal: false, explicacion: 'El dueño de la cuenta dijo que no fue él quien pidió entrar. Nadie entró; revisa desde dónde se pidió.' },
            qr: { pedido_desde_ip: q.ip_pide, pedido_desde_red: seg.redDe(q.ip_pide), pedido_con: seg.describirUA(q.ua_pide).texto, pedido: q.creado } } });
    res.json({ message: 'Cancelado. Nadie entró a tu cuenta.' });
}));
app.post('/api/auth/registro-cliente', limiteAuth, captchaMw, registrarCliente);
// Casilla "No soy un robot" (Google reCAPTCHA) en iniciar sesión, crear
// cuenta y recuperar contraseña. Si no hay claves en el .env no se pide.
// Pase para "npm run prueba:seguridad" en la MISMA computadora del servidor:
// al arrancar se genera una clave aleatoria en .pruebas-token (fuera de git).
// Solo se acepta si la conexión es local (127.0.0.1 / ::1, sin contar
// cabeceras que se puedan falsificar). Así las pruebas evalúan el bloqueo de
// cuentas y sesiones sin tener que marcar la casilla de reCAPTCHA.
const TOKEN_PRUEBAS = crypto.randomBytes(24).toString('hex');
try { require('fs').writeFileSync(path.join(__dirname, '.pruebas-token'), TOKEN_PRUEBAS, { mode: 0o600 }); } catch { /* sin pase: las pruebas pedirán captcha */ }
// IPs de esta computadora (localhost y las de sus tarjetas de red: si el
// script ataca a http://192.168.1.67:3000 desde aquí mismo, llega con esa IP).
function ipsDeEstaCompu() {
    const ips = new Set(['127.0.0.1', '::1']);
    for (const lista of Object.values(require('os').networkInterfaces())) for (const i of lista || []) ips.add(i.address.replace(/%.*$/, ''));
    return ips;
}
function esPruebaLocal(req) {
    const t = String(req.get('x-kozmok-pruebas') || '');
    if (t.length !== TOKEN_PRUEBAS.length || !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(TOKEN_PRUEBAS))) return false;
    // La IP del socket (no cabeceras): otra computadora no puede tener la nuestra.
    const ip = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '').replace(/%.*$/, '');
    return ipsDeEstaCompu().has(ip);
}
async function pedirCaptcha(req, res, next) {
    if (!captcha.configurado() || esPruebaLocal(req)) return next();
    const r = await captcha.verificar(req.body && req.body.captcha, seg.ipDe(req));
    if (r.ok) return next();
    if (r.sinConexion) return res.status(503).json({ message: 'No pudimos comprobar la casilla "No soy un robot" (sin conexión con Google). Intenta de nuevo.', captcha: true });
    await seg.registrarEvento(req, { tipo: 'captcha', severidad: 'baja', detalle: `Captcha rechazado en ${req.path}: ${(r.errores || []).join(', ') || 'sin token'}` });
    return res.status(400).json({ message: req.body && req.body.captcha ? 'La casilla "No soy un robot" venció o no es válida. Márcala otra vez.' : 'Marca la casilla "No soy un robot".', captcha: true });
}
function captchaMw(req, res, next) { pedirCaptcha(req, res, next).catch(next); }
app.get('/api/config/captcha', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ activo: captcha.configurado(), site_key: captcha.configurado() ? captcha.CFG.sitio : null });
});

app.post('/api/auth/registro', limiteAuth, captchaMw, registrarCliente);
app.post('/api/auth/login-usuario', limiteAuth, captchaMw, loginUsuario);

// Confirmar el correo con el código de 6 dígitos.
app.post('/api/auth/verificar-correo', limiteAuth, requireCliente, asyncRoute(async (req, res) => {
    const codigo = String((req.body || {}).codigo || '').replace(/\D/g, '');
    const r = await pool.query(
        `SELECT id, correo_verificado, verificacion_hash, verificacion_intentos,
                verificacion_expira < CURRENT_TIMESTAMP AS vencido
         FROM clientes WHERE id = $1`, [req.cliente.id]);
    const c = r.rows[0];
    const datos = async () => (await pool.query(`SELECT ${CAMPOS_CLIENTE} FROM clientes WHERE id = $1`, [req.cliente.id])).rows[0];
    if (c.correo_verificado) return res.json({ success: true, ya_verificado: true, cliente: await datos() });
    if (codigo.length !== 6) return res.status(400).json({ message: 'Escribe los 6 dígitos del código' });
    if (!c.verificacion_hash || c.vencido) return res.status(400).json({ message: 'El código ya venció. Pide uno nuevo.', vencido: true });
    if (c.verificacion_intentos >= VERIF_MAX_INTENTOS) return res.status(429).json({ message: 'Demasiados intentos con este código. Pide uno nuevo.', vencido: true });
    const ok = crypto.timingSafeEqual(Buffer.from(hashCodigo(c.id, codigo)), Buffer.from(c.verificacion_hash));
    if (!ok) {
        const n = c.verificacion_intentos + 1;
        await pool.query('UPDATE clientes SET verificacion_intentos = $2 WHERE id = $1', [c.id, n]);
        const quedan = VERIF_MAX_INTENTOS - n;
        return res.status(400).json({ message: quedan > 0 ? `El código no coincide. Te quedan ${quedan} intento(s).` : 'El código no coincide. Pide uno nuevo.', vencido: quedan <= 0 });
    }
    await pool.query(
        `UPDATE clientes SET correo_verificado = TRUE, verificacion_hash = NULL, verificacion_expira = NULL, verificacion_intentos = 0
         WHERE id = $1`, [c.id]);
    // Correo confirmado: llega el cupón de bienvenida (una sola vez).
    const cupon = await cupones.darBienvenida(pool, c.id, { base: urlPublica(req) }).catch(() => null);
    res.json({ success: true, cliente: await datos(), cupon_bienvenida: cupon ? { codigo: cupon.codigo, beneficio: cupones.beneficio(cupon) } : null });
}));

// Mandar otro código (uno por minuto).
app.post('/api/auth/reenviar-verificacion', limiteAuth, requireCliente, asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT id, nombre, correo, codigo_socio, correo_verificado,
                EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - verificacion_enviada))::int AS hace
         FROM clientes WHERE id = $1`, [req.cliente.id]);
    const c = r.rows[0];
    if (c.correo_verificado) return res.json({ success: true, ya_verificado: true });
    if (!correo_.configurado()) return res.status(503).json({ message: 'Por ahora no podemos enviar correos. Intenta más tarde.' });
    if (c.hace != null && c.hace < VERIF_ESPERA_REENVIO_S)
        return res.status(429).json({ message: `Espera ${VERIF_ESPERA_REENVIO_S - c.hace} segundos para pedir otro código.`, espera: VERIF_ESPERA_REENVIO_S - c.hace });
    await enviarCodigoVerificacion(pool, req, c);
    res.json({ success: true, message: `Te enviamos un código nuevo a ${c.correo}.`, espera: VERIF_ESPERA_REENVIO_S });
}));
// POST /api/auth/login sirve a los dos: con { "tipo": "cliente" | "usuario" };
// sin tipo, "correo" = cliente de la tienda y "email" = equipo (ERP).
app.post('/api/auth/login', limiteAuth, captchaMw, (req, res, next) => {
    const tipo = req.body.tipo || ((req.body.correo && !req.body.email) ? 'cliente' : 'usuario');
    return (tipo === 'cliente' ? loginCliente : loginUsuario)(req, res, next);
});

// =========================================================
// CATEGORÍAS Y PRODUCTOS (catálogo público)
// =========================================================

app.get('/api/categorias', asyncRoute(async (req, res) => {
    const filas = await enCache('categorias', async () => (await pool.query('SELECT * FROM categorias ORDER BY id ASC')).rows, 5 * 60 * 1000);
    cachePublica(res, 60);
    res.json(filas);
}));

// =========================================================
// PROMOCIONES E IMPUESTOS (Etapa 4) — helpers compartidos
//   Los usan el catálogo (precio con descuento), el carrito, el
//   checkout de la tienda y las órdenes del ERP, para que el
//   precio que ve el cliente sea el mismo que se cobra.
// =========================================================
const redondear = (n) => Math.round(Number(n || 0) * 100) / 100;

// Promociones activas y dentro de su vigencia en este momento.
// ---------------------------------------------------------
// CACHÉ EN MEMORIA de lecturas públicas (catálogo, categorías, promociones).
// Cada visita a la tienda pedía el catálogo completo varias veces; ahora
// la misma respuesta se reutiliza unos segundos y se tira en cuanto el
// equipo cambia algo en el panel o alguien compra (el stock cambió).
// El checkout siempre vuelve a leer stock y precios de la base.
// ---------------------------------------------------------
const CACHE = new Map();
const CACHE_TTL_MS = 30 * 1000;
async function enCache(clave, fn, ttl = CACHE_TTL_MS) {
    const c = CACHE.get(clave);
    if (c && c.hasta > Date.now()) return c.valor;
    const valor = await fn();
    CACHE.set(clave, { valor, hasta: Date.now() + ttl });
    if (CACHE.size > 300) CACHE.delete(CACHE.keys().next().value);   // tope de memoria
    return valor;
}
function invalidarCache() { CACHE.clear(); versionCatalogo++; }
let versionCatalogo = 0;
const cachePublica = (res, s = 20) => res.set('Cache-Control', `public, max-age=${s}`);
// Cualquier cambio que sí toque catálogo, precios o stock (panel, compras,
// cancelaciones, devoluciones) tira la caché al terminar bien. Las acciones
// frecuentes del cliente que no los tocan (carrito, favoritos, sesión,
// chatbot) no la tiran, para que siga sirviendo.
const NO_TOCA_CATALOGO = /^\/api\/(carrito|auth|chatbot|eventos|clientes\/\d+\/(favoritos|preferencias|direcciones|metodos-pago)|soporte|tickets)/;
app.use((req, res, next) => {
    if (req.method !== 'GET' && req.path.startsWith('/api/') && !NO_TOCA_CATALOGO.test(req.path)) {
        res.on('finish', () => { if (res.statusCode < 400) invalidarCache(); });
    }
    next();
});

async function promocionesVigentes(db = pool) {
    // Dentro de una transacción (checkout) se lee directo de la base.
    if (db === pool) return enCache('promos', () => leerPromocionesVigentes(pool));
    return leerPromocionesVigentes(db);
}
async function leerPromocionesVigentes(db) {
    const r = await db.query(
        `SELECT pr.*, c.nombre AS categoria_nombre, p.nombre AS producto_nombre
         FROM promociones pr
         LEFT JOIN categorias c ON c.id = pr.categoria_id
         LEFT JOIN productos p ON p.id = pr.producto_id
         WHERE pr.estado = 'activa' AND pr.fecha_inicio <= CURRENT_TIMESTAMP AND pr.fecha_fin >= CURRENT_TIMESTAMP
         ORDER BY pr.fecha_fin ASC`);
    return adjuntarAlcance(db, r.rows.map((x) => ({ ...x, valor: Number(x.valor) })));
}

// ---------------------------------------------------------
// Alcance de una promoción:
//   todos      todo el catálogo
//   filtro     categoría, marca y/o palabras del nombre ("mouse, teclado"),
//              combinables: p. ej. los mouse Logitech de Periféricos
//   seleccion  productos elegidos uno por uno (tabla promocion_productos)
//   categoria / producto: promociones anteriores, se siguen respetando
// ---------------------------------------------------------
const sinAcentos = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const palabrasPromo = (t) => String(t || '').split(',').map(sinAcentos).filter(Boolean);
function productoEnPromo(pr, p, sel) {
    switch (pr.alcance) {
        case 'todos': return true;
        case 'categoria': return Number(pr.categoria_id) === Number(p.categoria_id);
        case 'producto': return Number(pr.producto_id) === Number(p.id);
        case 'filtro': {
            if (pr.categoria_id && Number(pr.categoria_id) !== Number(p.categoria_id)) return false;
            if (pr.marca && sinAcentos(pr.marca) !== sinAcentos(p.marca)) return false;
            const pal = palabrasPromo(pr.texto);
            return !pal.length || pal.some((w) => sinAcentos(p.nombre).includes(w));
        }
        case 'seleccion': return !!(sel && sel.includes(Number(p.id)));
        default: return false;
    }
}
// Agrega a cada promoción: ids (no sale en el JSON), productos (activos que
// aplican), productos_ids (si es selección) y producto_nombre si es uno solo.
async function adjuntarAlcance(db, promos) {
    if (!promos.length) return promos;
    const ids = promos.map((x) => Math.floor(Number(x.id))).filter((n) => n > 0);
    const [prods, sel] = await Promise.all([
        db.query('SELECT id, categoria_id, marca, nombre, activo FROM productos'),
        db.query(`SELECT promocion_id, producto_id FROM promocion_productos WHERE promocion_id IN (${ids.join(',') || 0})`),
    ]);
    for (const pr of promos) {
        const elegidos = pr.alcance === 'seleccion' ? sel.rows.filter((x) => x.promocion_id === pr.id).map((x) => Number(x.producto_id)) : null;
        const aplican = prods.rows.filter((p) => productoEnPromo(pr, p, elegidos));
        Object.defineProperty(pr, 'ids', { value: new Set(aplican.map((p) => Number(p.id))), enumerable: false });
        pr.productos = aplican.filter((p) => p.activo).length;
        if (elegidos) {
            pr.productos_ids = elegidos;
            if (elegidos.length === 1) { const u = prods.rows.find((p) => Number(p.id) === elegidos[0]); pr.producto_id = elegidos[0]; pr.producto_nombre = u ? u.nombre : pr.producto_nombre; }
        }
    }
    return promos;
}
// "en Periféricos", "en mouse Logitech", "en 5 productos seleccionados"…
function dondePromo(pr) {
    if (pr.alcance === 'todos') return 'en toda la tienda';
    if (pr.alcance === 'categoria') return `en ${pr.categoria_nombre}`;
    if (pr.alcance === 'producto' || (pr.alcance === 'seleccion' && pr.productos_ids && pr.productos_ids.length === 1)) return `en ${pr.producto_nombre}`;
    if (pr.alcance === 'seleccion') return `en ${(pr.productos_ids || []).length} productos seleccionados`;
    const partes = [pr.texto ? String(pr.texto).split(',').map((w) => w.trim().toLowerCase()).filter(Boolean).join(' y ') : null, pr.marca ? (pr.texto ? pr.marca : `productos ${pr.marca}`) : null, pr.categoria_nombre ? `${pr.texto || pr.marca ? 'de' : ''} ${pr.categoria_nombre}`.trim() : null];
    return `en ${partes.filter(Boolean).join(' ')}`;
}

// Descuento por pieza que da una promoción a un producto (nunca más que su precio).
function descuentoPromo(promo, precio) {
    const d = promo.tipo_descuento === 'porcentaje' ? Number(precio) * promo.valor / 100 : promo.valor;
    return redondear(Math.min(Number(precio), d));
}

// La promoción que más descuenta a un producto (o null).
function mejorPromocion(producto, promos) {
    let mejor = null;
    for (const pr of promos) {
        const pid = Number(producto.id ?? producto.producto_id);
        const aplica = pr.ids ? pr.ids.has(pid) : productoEnPromo(pr, { ...producto, id: pid });
        if (!aplica) continue;
        const d = descuentoPromo(pr, producto.precio);
        if (d > 0 && (!mejor || d > mejor.descuento_unitario)) mejor = { promo: pr, descuento_unitario: d };
    }
    return mejor;
}

// Agrega a cada producto: promocion {id, nombre, tipo_descuento, valor, fecha_fin},
// descuento_unitario y precio_final (precio con la promoción aplicada).
function decorarPrecios(rows, promos) {
    return rows.map((p) => {
        const m = mejorPromocion(p, promos);
        return {
            ...p,
            promocion: m ? { id: m.promo.id, nombre: m.promo.nombre, tipo_descuento: m.promo.tipo_descuento, valor: m.promo.valor, fecha_fin: m.promo.fecha_fin } : null,
            descuento_unitario: m ? m.descuento_unitario : 0,
            precio_final: redondear(Number(p.precio) - (m ? m.descuento_unitario : 0)),
        };
    });
}

async function impuestosActivos(db = pool) {
    const r = await db.query(`SELECT id, nombre, porcentaje FROM impuestos WHERE estado = 'activo' ORDER BY id`);
    return r.rows.map((x) => ({ ...x, porcentaje: Number(x.porcentaje) }));
}

const ENVIO_COSTO = 199;            // envío estándar (sin Envia.com o si la paquetería no responde)
const ENVIO_GRATIS_DESDE = 10000;

// ---------------------------------------------------------
// ENVÍO ELEGIDO POR EL CLIENTE
// En el paso "Envío" del carrito se cotiza con las paqueterías (Envia.com)
// según el peso y medidas de lo que compra y el código postal de destino;
// el cliente elige y paga lo que cobra la paquetería. Desde
// ENVIO_GRATIS_DESDE la opción más barata sale gratis y las demás cuestan la
// diferencia. Las opciones quedan guardadas en el servidor (con una clave)
// y el pedido solo acepta una de ellas: el precio nunca lo pone el navegador.
// ---------------------------------------------------------
// Peso y caja típicos por categoría (para productos sin dato propio).
function empaqueTipico(categoria, tipoComponente) {
    const c = String(categoria || '').toLowerCase();
    const comp = { cpu: [0.4, 15, 12, 8], placa_base: [1.5, 35, 30, 8], ram: [0.2, 15, 10, 3], gpu: [1.8, 35, 15, 8],
        almacenamiento: [0.3, 15, 10, 4], fuente: [2.2, 22, 18, 10], gabinete: [9, 55, 28, 52] }[tipoComponente];
    const [peso, largo, ancho, alto] = comp
        || (c.includes('laptop') ? [3, 45, 32, 9]
            : c.includes('escritorio') ? [11, 55, 28, 50]
            : c.includes('monitor') ? [6.5, 70, 16, 48]
            : c.includes('perif') ? [1.2, 45, 20, 8]
            : c.includes('componente') ? [1, 25, 20, 10]
            : [0.6, 20, 15, 8]);
    return { peso, largo, ancho, alto };
}
// Cajas del pedido. Mientras todo quepa va en una sola (suma de pesos; de
// base, el largo y ancho mayores; de alto, lo necesario para el volumen +15 %
// de relleno). Si pesa más de CAJA_MAX_KG o queda más alta que CAJA_MAX_CM se
// reparte en varias, así la paquetería cobra el peso completo.
const CAJA_MAX_KG = 60;
const CAJA_MAX_CM = 120;
function medidasCaja(c) {
    return { peso: Math.round(c.peso * 100) / 100, largo: Math.ceil(c.L), ancho: Math.ceil(c.W),
        alto: Math.max(Math.ceil(c.H), Math.ceil((c.vol * (c.piezas > 1 ? 1.15 : 1)) / (c.L * c.W))), piezas: c.piezas };
}
function cajasDeProductos(prods) {
    const piezas = [];
    for (const p of prods) {
        const t = empaqueTipico(p.categoria, p.tipo_componente);
        const n = Math.max(1, Math.floor(Number(p.cantidad)) || 1);
        const peso = Number(p.peso_kg) || t.peso;
        const [L, W, H] = [Number(p.largo_cm) || t.largo, Number(p.ancho_cm) || t.ancho, Number(p.alto_cm) || t.alto].sort((a, b) => b - a);
        for (let i = 0; i < n; i++) piezas.push({ peso, L, W, H, vol: L * W * H, piezas: 1 });
    }
    piezas.sort((a, b) => b.peso - a.peso || b.vol - a.vol);
    const cajas = [];
    for (const x of piezas) {
        let puesta = false;
        for (const c of cajas) {
            const junta = { peso: c.peso + x.peso, vol: c.vol + x.vol, L: Math.max(c.L, x.L), W: Math.max(c.W, x.W), H: Math.max(c.H, x.H), piezas: c.piezas + 1 };
            if (junta.peso > CAJA_MAX_KG || medidasCaja(junta).alto > Math.max(CAJA_MAX_CM, junta.H)) continue;
            Object.assign(c, junta); puesta = true; break;
        }
        if (!puesta) cajas.push({ ...x });
    }
    return cajas.map(medidasCaja);
}

const ENVIO_OPCIONES_MIN = 60;               // minutos que vale una cotización
const cotizacionesEnvio = new Map();         // clave → { cliente_id, firma, cp, opciones, minimo, creado }
const consultasEnvio = new Map();            // cliente → horas de sus últimas cotizaciones
setInterval(() => {
    const lim = Date.now() - ENVIO_OPCIONES_MIN * 60000;
    for (const [k, v] of cotizacionesEnvio) if (v.creado < lim) cotizacionesEnvio.delete(k);
    consultasEnvio.clear();
}, 10 * 60000).unref();
// Lo que se compra, sin importar el orden (si cambia el carrito, cambia la caja).
const firmaEnvio = (items) => items.map((i) => `${Number(i.producto_id)}x${Math.floor(Number(i.cantidad) || 0)}`).sort().join(',');
// Sin paqueterías: $199 por caja (casi todos los pedidos van en una).
const opcionEstandar = (cajas = 1) => ({ id: 'estandar', carrier: null, servicio: null, paqueteria: 'Envío estándar', descripcion: 'Paquetería asignada por Kozmok',
    entrega: '2 a 5 días hábiles', sucursal: false, precio: ENVIO_COSTO * Math.max(1, cajas) });
// Envío que paga el cliente con la opción elegida y la base de la compra.
const envioDeOpcion = (op, minimo, base) => redondear(base >= ENVIO_GRATIS_DESDE ? Math.max(0, op.precio - minimo) : op.precio);
// Destino para la guía: CP, ciudad y estado de la cotización (no cambian el
// precio si se toman de ahí) y lo demás como quedó al confirmar la compra.
function destinoParaGuia(cotizado, contacto) {
    const d = { ...(cotizado || {}) };
    const c = contacto && typeof contacto === 'object' ? contacto : {};
    const largos = { nombre: 80, calle: 120, numero: 20, colonia: 100, referencias: 120 };
    for (const [k, max] of Object.entries(largos)) if (c[k] != null && String(c[k]).trim()) d[k] = String(c[k]).trim().slice(0, max);
    const tel = String(c.telefono || '').replace(/\D/g, '').replace(/^52(?=\d{10}$)/, '');
    if (tel.length === 10) d.telefono = tel;
    return d;
}
// Con paquetería elegida el pedido no se crea si falta un dato de la guía
// (así el equipo no tiene que pedírselo después al cliente).
function exigirDestinoCompleto(opcion, contacto) {
    if (!opcion || !opcion.carrier) return;
    const falta = envia.faltaDestino(destinoParaGuia(opcion.destino, contacto));
    if (falta.length) throw new Error(`A la dirección de envío le falta ${falta.map((x) => x.texto).join(', ')}`);
}
// Opción guardada que manda el navegador ({ clave, opcion }); null si no vale.
function opcionEnvioGuardada(sel, clienteId, items) {
    if (!sel || !sel.clave) return null;
    const c = cotizacionesEnvio.get(String(sel.clave));
    if (!c || c.cliente_id !== clienteId || Date.now() - c.creado > ENVIO_OPCIONES_MIN * 60000) return null;
    if (items && c.firma !== firmaEnvio(items)) return null;
    const op = c.opciones.find((o) => o.id === String(sel.opcion));
    return op ? { ...op, minimo: c.minimo, cp: c.cp, destino: c.destino } : null;
}

// Calcula el total de una compra. `lineas`: [{producto_id, categoria_id,
// precio, cantidad, garantia_costo}]. Devuelve el desglose completo y, por
// línea, la promoción aplicada y su descuento.
//   subtotal          = productos + garantías (precio de lista)
//   descuento_promo   = suma de promociones
//   base_impuestos    = subtotal - descuento_promo
//   impuestos         = base x cada impuesto activo
//   envío             = el de la paquetería elegida (opcionEnvio; desde $10,000
//                       la más barata es gratis), 'pendiente' = aún sin elegir
//                       (0), o sin opción: $199, gratis desde $10,000 (ERP)
//   total             = base + impuestos + envío - descuento_puntos
function cotizarLineas(lineas, promos, impuestos, { descuentoPuntos = 0, cupon = null, opcionEnvio } = {}) {
    let productos = 0, garantias = 0, descuentoPromo = 0;
    const promosAplicadas = {};
    const detalle = lineas.map((l) => {
        const m = mejorPromocion({ id: l.producto_id, categoria_id: l.categoria_id, precio: l.precio }, promos);
        const descuento = m ? redondear(m.descuento_unitario * l.cantidad) : 0;
        productos += Number(l.precio) * l.cantidad;
        garantias += Number(l.garantia_costo || 0);
        descuentoPromo += descuento;
        if (m) {
            const k = m.promo.id;
            promosAplicadas[k] = promosAplicadas[k] || { id: k, nombre: m.promo.nombre, monto: 0 };
            promosAplicadas[k].monto = redondear(promosAplicadas[k].monto + descuento);
        }
        return { ...l, promocion_id: m ? m.promo.id : null, promocion_nombre: m ? m.promo.nombre : null, descuento };
    });
    productos = redondear(productos); garantias = redondear(garantias); descuentoPromo = redondear(descuentoPromo);
    const subtotal = redondear(productos + garantias);
    const base = redondear(subtotal - descuentoPromo);
    const impDetalle = impuestos.map((t) => ({ nombre: t.nombre, porcentaje: t.porcentaje, monto: redondear(base * t.porcentaje / 100) }));
    const impTotal = redondear(impDetalle.reduce((a, t) => a + t.monto, 0));
    const envio = lineas.length === 0 || opcionEnvio === 'pendiente' ? 0
        : opcionEnvio ? envioDeOpcion(opcionEnvio, opcionEnvio.minimo, base)
        : (base >= ENVIO_GRATIS_DESDE ? 0 : ENVIO_COSTO);
    const puntos = redondear(Math.min(Number(descuentoPuntos) || 0, base));
    // Cupón: sobre lo que se cobra con impuestos (como los puntos), sin
    // dejar el total por debajo del envío.
    const cc = cupon ? cupones.calcular(cupon, { base, bruto: Math.max(0, base + impTotal - puntos) }) : { monto: 0 };
    return {
        lineas: detalle,
        productos, garantias, subtotal,
        descuento_promocion: descuentoPromo,
        promociones: Object.values(promosAplicadas),
        base_impuestos: base,
        impuestos: impDetalle,
        impuestos_total: impTotal,
        envio,
        envio_gratis_desde: ENVIO_GRATIS_DESDE,
        envio_pendiente: opcionEnvio === 'pendiente' && lineas.length > 0,
        envio_opcion: opcionEnvio && opcionEnvio !== 'pendiente'
            ? { paqueteria: opcionEnvio.paqueteria, descripcion: opcionEnvio.descripcion, entrega: opcionEnvio.entrega, sucursal: !!opcionEnvio.sucursal } : null,
        descuento_puntos: puntos,
        descuento_cupon: cc.monto,
        cupon: cupon ? { codigo: cupon.codigo, beneficio: cupones.beneficio(cupon), aplicado: cc.monto > 0, error: cc.error || null } : null,
        total: redondear(base + impTotal + envio - puntos - cc.monto),
    };
}

// Consulta del catálogo (la usan GET /api/productos y GET /api/catalogo).
// Filtros: categoria (nombre o id), uso, marca, precio_min, precio_max,
// busqueda / buscar, destacado=1, promocion=1, orden=novedades, material=aluminio.
// Campos internos que el público no debe ver (costos, proveedor, estrategia)
const CAMPOS_INTERNOS_PRODUCTO = ['costo_unitario', 'proveedor_id', 'vendedor_id', 'restock'];
function productoPublico(p) {
    if (!p) return p;
    const out = { ...p };
    for (const k of CAMPOS_INTERNOS_PRODUCTO) delete out[k];
    return out;
}
function consultarCatalogo(q) {
    const clave = 'cat:' + JSON.stringify(Object.keys(q).sort().map((k) => [k, q[k]]));
    return enCache(clave, async () => (await leerCatalogo(q)).map(productoPublico));
}
async function leerCatalogo(q) {
    if (q.ids) {   // atajo para el comparador: ?ids=1,2,3 (máximo 4)
        const ids = String(q.ids).split(',').map(Number).filter((n) => n > 0).slice(0, 4);
        if (ids.length === 0) return [];
        const r = await pool.query(
            `SELECT p.*, c.nombre AS categoria_nombre FROM productos p
             LEFT JOIN categorias c ON p.categoria_id = c.id WHERE p.id = ANY($1)`, [ids]);
        const promos = await promocionesVigentes();
        return decorarPrecios(ids.map((id) => r.rows.find((x) => x.id === id)).filter(Boolean), promos);
    }
    const { categoria, uso, precio_min, precio_max, marca } = q;
    const busqueda = q.busqueda || q.buscar;
    const cond = ['p.activo = true'];
    const values = [];
    let i = 1;
    if (categoria) {
        if (/^\d+$/.test(String(categoria))) { cond.push(`p.categoria_id = $${i++}`); values.push(Number(categoria)); }
        else { cond.push(`c.nombre = $${i++}`); values.push(categoria); }
    }
    if (uso) { cond.push(`$${i++} = ANY(p.uso_recomendado)`); values.push(uso); }
    if (marca) { cond.push(`p.marca ILIKE $${i++}`); values.push(`%${marca}%`); }
    if (q.material) { cond.push(`$${i++} = ANY(p.materiales)`); values.push(String(q.material)); }
    if (precio_min) { cond.push(`p.precio >= $${i++}`); values.push(precio_min); }
    if (precio_max) { cond.push(`p.precio <= $${i++}`); values.push(precio_max); }
    if (busqueda) { cond.push(`(p.nombre ILIKE $${i} OR p.descripcion ILIKE $${i} OR p.marca ILIKE $${i})`); values.push(`%${busqueda}%`); i++; }
    if (q.destacado === '1' || q.destacado === 'true') cond.push('p.destacado = true');
    if (q.disponible === '1' || q.disponible === 'true') cond.push('p.stock > 0');
    const orden = q.orden === 'novedades' ? 'p.fecha_creacion DESC, p.id DESC' : 'p.nombre ASC';
    const result = await pool.query(`
        SELECT p.*, c.nombre AS categoria_nombre, c.icono AS categoria_icono
        FROM productos p LEFT JOIN categorias c ON p.categoria_id = c.id
        WHERE ${cond.join(' AND ')}
        ORDER BY ${orden}`, values);
    let filas = decorarPrecios(result.rows, await promocionesVigentes());
    if (q.promocion === '1' || q.promocion === 'true') filas = filas.filter((p) => p.promocion);
    // Productos de una promoción concreta (los que entran en ella, aunque otra descuente más).
    if (/^\d+$/.test(String(q.promo || ''))) {
        const pr = (await promocionesVigentes()).find((x) => x.id === Number(q.promo));
        filas = pr ? filas.filter((p) => pr.ids.has(Number(p.id))) : [];
    }
    return filas;
}

async function productoDelCatalogo(id) {
    const result = await pool.query(
        `SELECT p.*, c.nombre AS categoria_nombre FROM productos p
         LEFT JOIN categorias c ON p.categoria_id = c.id WHERE p.id = $1`, [id]);
    if (result.rows.length === 0) return null;
    const [p] = decorarPrecios(result.rows, await promocionesVigentes());
    return { ...p, garantias: planesParaProducto(p.precio) };
}

app.get('/api/productos', asyncRoute(async (req, res) => { cachePublica(res); res.json(await consultarCatalogo(req.query)); }));
app.get('/api/productos/:id', asyncRoute(async (req, res) => {
    const p = await enCache('prod:' + Number(req.params.id), () => productoDelCatalogo(req.params.id));
    if (!p) return res.status(404).json({ message: 'Producto no encontrado' });
    cachePublica(res);
    res.json(productoPublico(p));
}));

// Existencia al momento de un producto (la ficha de la tienda la consulta al
// abrirse; no pasa por la caché del catálogo). Solo dice cuántas piezas hay
// y cuántas se pueden llevar en un pedido.
app.get('/api/productos/:id/existencia', asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ message: 'Producto no encontrado' });
    const r = await pool.query('SELECT stock, stock_minimo FROM productos WHERE id = $1 AND activo = TRUE', [id]);
    if (!r.rows.length) return res.status(404).json({ message: 'Producto no encontrado' });
    const { stock, stock_minimo } = r.rows[0];
    res.set('Cache-Control', 'no-store');
    res.json({ stock, stock_minimo, disponible: stock > 0, max_por_pedido: Math.min(stock, MAX_PIEZAS_POR_PRODUCTO) });
}));

// Etapa 4 · 4.1.1 Catálogo de artículos (nombres del documento):
//   GET /catalogo, /catalogo/{id}, /catalogo?categoria=..., /catalogo?buscar=...
app.get('/api/catalogo', asyncRoute(async (req, res) => { cachePublica(res); res.json(await consultarCatalogo(req.query)); }));
app.get('/api/catalogo/:id', asyncRoute(async (req, res) => {
    const p = await enCache('prod:' + Number(req.params.id), () => productoDelCatalogo(req.params.id));
    if (!p || !p.activo) return res.status(404).json({ message: 'Producto no encontrado' });
    cachePublica(res);
    res.json(productoPublico(p));
}));

// Regla del Club para mostrar "Ganas X puntos" en el catálogo antes de
// comprar: con sesión usa el nivel del cliente; sin sesión, Bronce.
app.get('/api/club/regla', asyncRoute(async (req, res) => {
    const cid = await clienteDeSesion(req);
    const nivel = await nivelDeCliente(cid);
    res.json({ pesos_por_punto: PESOS_POR_PUNTO, valor_punto: VALOR_PUNTO, con_sesion: !!cid,
               nivel: { clave: nivel.clave, nombre: nivel.nombre, multiplicador: nivel.multiplicador } });
}));

// Cotización de una compra (lo que se va a cobrar, con promociones,
// impuestos, envío y puntos). La usan el carrito y el resumen del checkout
// para mostrar el mismo desglose que después guarda el pedido.
//   body: { items: [{producto_id, cantidad, garantia}], puntos_canjear }
// Líneas de una compra a partir de lo que manda el carrito (precios y peso
// de la base, no del navegador).
async function lineasDeItems(items) {
    const ids = items.map((i) => Number(i.producto_id)).filter(Boolean);
    const prods = ids.length ? (await pool.query(
        `SELECT p.id, p.nombre, p.precio, p.categoria_id, p.stock, p.peso_kg, p.largo_cm, p.ancho_cm, p.alto_cm, p.tipo_componente, c.nombre AS categoria
         FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.id = ANY($1) AND p.activo = TRUE`, [ids])).rows : [];
    return items.map((i) => {
        const p = prods.find((x) => x.id === Number(i.producto_id));
        if (!p) return null;
        const cantidad = Math.max(1, Math.floor(Number(i.cantidad) || 1));
        return { producto_id: p.id, nombre: p.nombre, categoria_id: p.categoria_id, precio: Number(p.precio), cantidad,
                 garantia_costo: costoGarantia(p.precio, planGarantia(i.garantia).clave) * cantidad,
                 empaque: { categoria: p.categoria, tipo_componente: p.tipo_componente, peso_kg: p.peso_kg, largo_cm: p.largo_cm, ancho_cm: p.ancho_cm, alto_cm: p.alto_cm, cantidad } };
    }).filter(Boolean);
}

app.post('/api/checkout/cotizar', asyncRoute(async (req, res) => {
    const items = Array.isArray(req.body.items) ? req.body.items : [];
    const lineas = await lineasDeItems(items);
    const puntos = Math.max(0, Math.floor(Number(req.body.puntos_canjear) || 0));
    const cid = await clienteDeSesion(req);
    // Envío: la opción que eligió (si sigue vigente) o, sin elegir, "por calcular".
    const opcionEnvio = opcionEnvioGuardada(req.body.envio, cid, lineas) || 'pendiente';
    const [promos, imps, nivel] = await Promise.all([promocionesVigentes(), impuestosActivos(), nivelDeCliente(cid)]);
    // Cupón elegido (solo con sesión y si es de esta cuenta y sigue vigente)
    let cupon = null, cupon_error = null;
    if (req.body.cupon) {
        if (!cid) cupon_error = 'Inicia sesión para usar tus cupones.';
        else { const r = await cupones.paraUsar(pool, cid, req.body.cupon); cupon = r.cupon; cupon_error = r.error || null; }
    }
    const cot = cotizarLineas(lineas, promos, imps, { descuentoPuntos: (puntos - (puntos % 100)) * VALOR_PUNTO, cupon, opcionEnvio });
    if (cupon_error) cot.cupon = { codigo: String(req.body.cupon).toUpperCase(), aplicado: false, error: cupon_error };
    // Puntos del Club que dará esta compra (sin sesión: nivel Bronce).
    const ganar = puntosPorCompra(cot.base_impuestos, nivel);
    res.json({ ...cot, puntos_a_ganar: ganar, puntos_a_ganar_valor: redondear(ganar * VALOR_PUNTO),
               nivel_club: { clave: nivel.clave, nombre: nivel.nombre, multiplicador: nivel.multiplicador }, con_sesion: !!cid });
}));

// Paso "Envío" del carrito: estados (para la dirección), si se cotiza con
// las paqueterías y desde cuánto es gratis.
app.get('/api/checkout/envios/config', asyncRoute(async (req, res) => {
    res.json({ paqueterias: envia.configurado(), estados: envia.ESTADOS, gratis_desde: ENVIO_GRATIS_DESDE, estandar: ENVIO_COSTO,
        nombres: envia.configurado() ? envia.CFG.paqueterias.map(nombrePaqueteria) : [] });
}));

// Ciudad, estado y colonias de un código postal (dirección nueva del carrito).
app.get('/api/envios/cp/:cp', requireCliente, asyncRoute(async (req, res) => {
    try { res.json(await envia.codigoPostal(req.params.cp)); }
    catch (e) { res.status(e.status && e.status < 500 ? e.status : 404).json({ message: e.status === 404 ? e.message : 'No pudimos revisar ese código postal; escribe la ciudad y el estado.' }); }
}));

// Opciones de envío para unos productos y un destino. `dueno` = de quién son
// (cliente id en la tienda, 'u<id>' para el equipo en el ERP): solo él puede
// usar la clave. Devuelve { clave, aviso, gratis, opciones: [{ id, paqueteria,
// descripcion, entrega, sucursal, precio, precio_cliente, mas_barata }] }.
async function cotizarOpcionesEnvio({ dueno, items, destino: d = {} }) {
    const falla = (message, status = 400) => Object.assign(new Error(message), { status, publico: true });
    // Cada cotización consulta a varias paqueterías: máximo 30 cada 10 minutos por persona.
    const ahora = Date.now();
    const usos = (consultasEnvio.get(dueno) || []).filter((t) => ahora - t < 10 * 60000);
    if (usos.length >= 30) throw falla('Ya se consultó muchas veces el envío; espera unos minutos.', 429);
    usos.push(ahora); consultasEnvio.set(dueno, usos);
    const lineas = await lineasDeItems(Array.isArray(items) ? items.slice(0, 50) : []);
    if (!lineas.length) throw falla('No hay productos para enviar');
    const cp = String(d.cp || '').replace(/\D/g, '');
    if (!/^\d{5}$/.test(cp)) throw falla('Escribe el código postal de 5 dígitos');
    const estado = envia.codigoEstado(d.estado);
    const destino = { cp, ciudad: String(d.ciudad || '').trim().slice(0, 80), estado, colonia: String(d.colonia || '').trim().slice(0, 100),
        calle: String(d.calle || '').trim().slice(0, 120), numero: String(d.numero || '').trim().slice(0, 20),
        // Para la guía (no cambian el precio): quién recibe, teléfono y referencias.
        nombre: String(d.nombre || '').trim().slice(0, 80), telefono: envia.telefono(d.telefono), referencias: String(d.referencias || '').trim().slice(0, 120) };
    const [promos, imps] = await Promise.all([promocionesVigentes(), impuestosActivos()]);
    const base = cotizarLineas(lineas, promos, imps).base_impuestos;

    let opciones = [], aviso = null;
    const cajas = cajasDeProductos(lineas.map((l) => l.empaque));
    if (envia.configurado()) {
        if (!estado || destino.ciudad.length < 2) throw falla('Falta la ciudad o el estado de la dirección');
        try {
            const r = await envia.cotizar({ destino: { cp, ciudad: destino.ciudad, estado, colonia: destino.colonia }, paquete: cajas,
                contenido: lineas[0].nombre, valor: base, soloCotizar: true });
            const vistos = new Set();   // una sola opción por servicio
            opciones = r.opciones.filter((o) => {
                const k = `${o.carrier}|${o.servicio}`;
                if (vistos.has(k)) return false;
                vistos.add(k); return true;
            }).slice(0, 12).map((o, i) => ({ id: String(i + 1), carrier: o.carrier, servicio: o.servicio, paqueteria: nombrePaqueteria(o.carrier),
                descripcion: o.descripcion, entrega: o.entrega, sucursal: !!o.sucursal, precio: o.precio }));
        } catch (e) {
            console.error('Cotizar envío:', e.message);
        }
        if (!opciones.length) aviso = 'Por ahora no pudimos consultar a las paqueterías; puedes enviarlo con nuestro envío estándar.';
    }
    if (!opciones.length) opciones = [opcionEstandar(cajas.length)];
    const minimo = Math.min(...opciones.map((o) => o.precio));
    const clave = crypto.randomBytes(12).toString('hex');
    cotizacionesEnvio.set(clave, { cliente_id: dueno, firma: firmaEnvio(lineas), cp, destino, opciones, minimo, creado: Date.now() });
    return {
        clave, aviso, cajas: cajas.length, gratis: base >= ENVIO_GRATIS_DESDE, gratis_desde: ENVIO_GRATIS_DESDE,
        opciones: opciones.map((o) => ({ id: o.id, paqueteria: o.paqueteria, descripcion: o.descripcion, entrega: o.entrega, sucursal: o.sucursal,
            precio: o.precio, precio_cliente: envioDeOpcion(o, minimo, base), mas_barata: o.precio === minimo })),
    };
}
const responderEnvios = (dueno) => asyncRoute(async (req, res) => {
    try { res.json(await cotizarOpcionesEnvio({ dueno: dueno(req), items: req.body.items, destino: req.body.destino })); }
    catch (e) { if (!e.publico) throw e; res.status(e.status).json({ message: e.message }); }
});
// Carrito de la tienda. body: { items, destino: { cp, ciudad, estado, colonia, calle, numero, nombre, telefono, referencias } }
app.post('/api/checkout/envios', requireCliente, responderEnvios((req) => req.cliente.id));

// Planes de garantía para un producto (los usa el modal del catálogo)
app.get('/api/productos/:id/garantias', asyncRoute(async (req, res) => {
    const r = await pool.query('SELECT precio FROM productos WHERE id = $1', [req.params.id]);
    if (r.rows.length === 0) return res.status(404).json({ message: 'Producto no encontrado' });
    res.json(planesParaProducto(r.rows[0].precio));
}));

// Reseñas públicas de un producto (promedio + lista)
app.get('/api/productos/:id/resenas', asyncRoute(async (req, res) => {
    const stats = await pool.query(
        'SELECT ROUND(AVG(calificacion), 1) AS promedio, COUNT(*)::int AS total FROM resenas WHERE producto_id = $1 AND NOT oculta',
        [req.params.id]
    );
    const lista = await pool.query(
        `SELECT re.calificacion, re.comentario, re.fecha, re.respuesta, re.respuesta_fecha, c.nombre AS cliente_nombre
         FROM resenas re JOIN clientes c ON re.cliente_id = c.id
         WHERE re.producto_id = $1 AND NOT re.oculta ORDER BY re.fecha DESC LIMIT 30`,
        [req.params.id]
    );
    // Si viene la sesión de un cliente: su reseña (si tiene) y si puede
    // reseñar, que es solo cuando ya recibió el producto.
    let mi_resena = null;
    let puede_resenar = false;
    const cid = await clienteDeSesion(req);
    if (cid) {
        const [mia, compra] = await Promise.all([
            pool.query('SELECT calificacion, comentario, fecha, respuesta, oculta FROM resenas WHERE cliente_id = $1 AND producto_id = $2', [cid, req.params.id]),
            clienteRecibioProducto(cid, req.params.id),
        ]);
        mi_resena = mia.rows[0] || null;
        puede_resenar = compra;
    }
    res.json({
        promedio: Number(stats.rows[0].promedio) || 0,
        total: stats.rows[0].total,
        resenas: lista.rows,
        mi_resena,
        puede_resenar,
        sesion: Boolean(cid),
    });
}));

// Una reseña solo la deja quien recibió el producto (pedido entregado).
async function clienteRecibioProducto(clienteId, productoId) {
    const r = await pool.query(
        `SELECT 1 FROM pedido_items pi JOIN pedidos p ON p.id = pi.pedido_id
          WHERE p.cliente_id = $1 AND pi.producto_id = $2 AND p.estado = 'entregado' LIMIT 1`,
        [clienteId, productoId]);
    return r.rows.length > 0;
}

// =========================================================
// CHATBOT DE RECOMENDACIONES
// Reglas: filtra por presupuesto + categoría explícitos (los
// que vienen de los chips) + stock, e infiere uso/presupuesto/
// categoría/palabras clave del texto libre para puntuar por
// relevancia. Nunca deja al cliente sin respuesta: si nada
// calza perfecto, regresa lo más cercano disponible.
// =========================================================
const USO_PALABRAS = {
    gaming: ['gam', 'jueg', 'jugar', 'jugad', 'fps', 'videojueg'],
    oficina: ['oficin', 'trabaj', 'excel', 'documento', 'ofimatic', 'ofimátic'],
    diseno: ['diseñ', 'diseno', 'edicion', 'edición', 'photoshop', 'illustrator', 'render', 'fotograf', 'video'],
    programacion: ['programa', 'codigo', 'código', 'desarroll', 'software', 'compilar'],
    estudiante: ['estudi', 'escuela', 'tarea', 'universidad', 'clases', 'carrera'],
    streaming: ['streaming', 'transmit', 'twitch', 'directo', 'stream'],
    servidor: ['servidor', 'server', 'nas'],
};
const CATEGORIA_PALABRAS = {
    'Laptops': ['laptop', 'portátil', 'portatil', 'notebook'],
    'PC de Escritorio': ['de escritorio', 'torre', 'pc de escritorio', 'computadora de escritorio'],
    'Monitores': ['monitor', 'pantalla'],
    'Componentes': ['tarjeta gráfica', 'tarjeta grafica', 'procesador', 'memoria ram', 'componente', 'ssd', 'disco duro', 'placa base', 'gabinete', 'fuente de poder'],
    'Periféricos': ['teclado', 'mouse', 'periférico', 'periferico'],
    'Accesorios': ['audífonos', 'audifonos', 'webcam', 'accesorio', 'bocina'],
};
const STOP_PALABRAS = new Set([
    'de', 'la', 'el', 'los', 'las', 'un', 'una', 'unos', 'unas', 'para', 'con', 'que', 'y', 'o',
    'en', 'a', 'mi', 'me', 'quiero', 'busco', 'necesito', 'algo', 'por', 'favor', 'es', 'del', 'al',
    'tengo', 'hola', 'buenas', 'buenos', 'dias', 'días', 'gracias', 'quisiera', 'puedes', 'puede',
]);

function analizarMensajeLibre(mensaje) {
    if (!mensaje || typeof mensaje !== 'string') return { presupuesto: null, uso: null, categoria: null, palabras: [] };
    const texto = mensaje.toLowerCase();

    // Presupuesto: "15 mil", "15,000", "$15000", "20k"
    let presupuesto = null;
    // Se ignoran los números que son modelo o especificación ("RTX 4060",
    // "i7-13700", "1080p", "16 GB", "144 Hz"): no son dinero.
    const milMatch = texto.match(/(\d+(?:[.,]\d+)?)\s*(mil|k\b)/);
    if (milMatch) presupuesto = Math.round(parseFloat(milMatch[1].replace(',', '.')) * 1000);
    else {
        for (const m of texto.matchAll(/(\$?)\s?(\d[\d,.]{2,7})/g)) {
            const antes = texto.slice(Math.max(0, m.index - 8), m.index);
            const despues = texto.slice(m.index + m[0].length, m.index + m[0].length + 6);
            const esModelo = /(rtx|gtx|rx|gt|i[3579]|ryzen\s*\d?|core|ultra|serie|series|modelo|m)[\s-]*$/.test(antes);
            const esMedida = /^\s*(gb|tb|mb|hz|mhz|ghz|w\b|mah|p\b|"|”|pulgadas|nits|dpi|rpm|fps)/.test(despues);
            if (!m[1] && (esModelo || esMedida)) continue;
            presupuesto = Number(m[2].replace(/[,.]/g, ''));
            break;
        }
    }

    let uso = null;
    for (const [clave, kws] of Object.entries(USO_PALABRAS)) {
        if (kws.some((k) => texto.includes(k))) { uso = clave; break; }
    }

    let categoria = null;
    for (const [nombre, kws] of Object.entries(CATEGORIA_PALABRAS)) {
        if (kws.some((k) => texto.includes(k))) { categoria = nombre; break; }
    }

    const palabras = texto
        .replace(/[^\p{L}0-9\s]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2 && !STOP_PALABRAS.has(w) && isNaN(Number(w)));

    return { presupuesto, uso, categoria, palabras };
}

app.post('/api/chatbot/recomendar', asyncRoute(async (req, res) => {
    const { uso, categoria, mensaje } = req.body;
    // El cliente sale de su sesión, no del cuerpo de la petición: si no,
    // cualquiera podría escribir interacciones en el CRM de otra persona.
    const cliente_id = await clienteDeSesion(req);
    const presupuesto = Number(req.body.presupuesto) > 0 ? Number(req.body.presupuesto) : null;
    const inferido = analizarMensajeLibre(mensaje);

    // Los valores explícitos (chips) siguen siendo filtro duro, igual que antes.
    // Lo inferido del texto libre solo suma puntaje: nunca deja la búsqueda en cero.
    const cond = ['p.activo = true', 'p.stock > 0'];
    const values = [];
    let i = 1;
    if (presupuesto) { cond.push(`p.precio <= $${i++}`); values.push(presupuesto); }
    if (categoria) { cond.push(`c.nombre = $${i++}`); values.push(categoria); }

    const query = `
        SELECT p.*, c.nombre AS categoria_nombre
        FROM productos p LEFT JOIN categorias c ON p.categoria_id = c.id
        WHERE ${cond.join(' AND ')}
        ORDER BY p.precio DESC
    `;
    const result = await pool.query(query, values);

    const usoFinal = uso || inferido.uso;
    const presupuestoFinal = presupuesto || inferido.presupuesto;

    // Puntaje: coincidencia de uso, cercanía al presupuesto, categoría y
    // palabras sueltas inferidas del texto libre, y disponibilidad de stock.
    let productos = result.rows.map((p) => {
        let score = 0;
        if (usoFinal && p.uso_recomendado && p.uso_recomendado.includes(usoFinal)) score += 3;
        if (presupuestoFinal) {
            const cercania = 1 - Math.abs(presupuestoFinal - p.precio) / presupuestoFinal;
            score += Math.max(cercania, 0) * 2;
        }
        if (!categoria && inferido.categoria && p.categoria_nombre === inferido.categoria) score += 2;
        if (inferido.palabras.length) {
            const texto = `${p.nombre} ${p.marca || ''} ${p.descripcion || ''} ${p.procesador || ''} ${p.tarjeta_grafica || ''}`.toLowerCase();
            score += inferido.palabras.filter((w) => texto.includes(w)).length * 1.2;
        }
        if (p.stock > p.stock_minimo) score += 0.5;
        return { ...p, score };
    });

    // Ordenado por puntaje: si nada es un match perfecto, esto ya deja
    // arriba lo más cercano disponible en vez de no regresar nada.
    productos.sort((a, b) => b.score - a.score);
    const sugerencias = productos.slice(0, 5);

    // Mensaje conversacional según lo que se entendió del texto/chips
    let respuesta;
    if (sugerencias.length === 0) {
        respuesta = presupuesto
            ? `No encontré equipo${categoria ? ` de ${categoria.toLowerCase()}` : ''} disponible con ese presupuesto (hasta $${Number(presupuesto).toLocaleString('es-MX')}). ¿Quieres que busque un rango más amplio?`
            : 'No encontré productos disponibles en inventario ahora mismo. ¿Puedes darme más detalles?';
    } else {
        const piezas = [];
        if (usoFinal) piezas.push(`para ${usoFinal}`);
        if (presupuestoFinal) piezas.push(`con un presupuesto cercano a $${Number(presupuestoFinal).toLocaleString('es-MX')}`);
        respuesta = piezas.length
            ? `Buscando ${piezas.join(' y ')}, esto es lo más cercano que tengo disponible:`
            : 'Con base en lo que escribiste, esto es lo más cercano que tengo disponible:';
    }

    try {
        await pool.query(
            `INSERT INTO chatbot_consultas (cliente_id, presupuesto, uso, categoria, mensaje, productos_sugeridos)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [cliente_id || null, presupuestoFinal || null, usoFinal || null, categoria || inferido.categoria || null, mensaje || null, sugerencias.map((s) => s.id)]
        );
        // Si hay cliente logueado, esto también cuenta como una interacción CRM
        if (cliente_id) {
            const USOS = { gaming: 'gaming', oficina: 'oficina', diseno: 'diseño', programacion: 'programación', estudiante: 'escuela', streaming: 'streaming', servidor: 'servidor' };
            const pide = mensaje ? `«${String(mensaje).slice(0, 200)}»`
                : [usoFinal ? `equipo para ${USOS[usoFinal] || usoFinal}` : 'una recomendación', presupuestoFinal ? `presupuesto de ${precioTxt(presupuestoFinal)}` : ''].filter(Boolean).join(', ');
            await pool.query(
                `INSERT INTO interacciones (cliente_id, tipo, descripcion, origen) VALUES ($1, 'chat', $2, 'chatbot')`,
                [cliente_id, `Usó el asesor en línea: ${pide}. Se le sugirieron ${sugerencias.length} producto(s)${sugerencias.length ? ': ' + sugerencias.slice(0, 3).map((x) => x.nombre).join(', ') : ''}.`]
            );
        }
    } catch (e) {
        // Registrar la consulta es opcional; si falla no se interrumpe la respuesta.
    }

    res.json({ respuesta, sugerencias });
}));

// =========================================================
// CARRITO  (requiere sesión de cliente)
//   Un cliente tiene un carrito (tabla carrito) con muchos productos
//   (carrito_detalle). Rutas del documento de la Etapa 4:
//     POST   /carrito/agregar
//     GET    /carrito/{cliente_id}
//     PUT    /carrito/item/{id}
//     DELETE /carrito/item/{id}
//     DELETE /carrito/vaciar/{cliente_id}
//   (y las anteriores POST /carrito, PUT/DELETE /carrito/{id}, DELETE /carrito)
// =========================================================
app.use('/api/carrito', requireCliente);

// Carrito del cliente (lo crea si no existe todavía).
async function carritoDe(db, clienteId) {
    const r = await db.query(
        `INSERT INTO carrito (cliente_id) VALUES ($1)
         ON CONFLICT (cliente_id) DO UPDATE SET cliente_id = EXCLUDED.cliente_id
         RETURNING *`, [clienteId]);
    return r.rows[0];
}

app.get('/api/carrito/:clienteId', mismoCliente, asyncRoute(async (req, res) => {
    const clienteId = req.cliente.id; // el de la sesión, no el de la URL
    const result = await pool.query(
        `SELECT cd.id, cd.cantidad, cd.precio_unitario, cd.garantia_clave, cd.garantia_plan, cd.garantia_meses, cd.garantia_costo,
                p.id AS producto_id, p.nombre, p.precio, p.imagen_url, p.stock, p.categoria_id, c.nombre AS categoria_nombre,
                p.activo, ca.id AS carrito_id, ca.estado AS carrito_estado
         FROM carrito ca
         JOIN carrito_detalle cd ON cd.carrito_id = ca.id
         JOIN productos p ON cd.producto_id = p.id
         LEFT JOIN categorias c ON c.id = p.categoria_id
         WHERE ca.cliente_id = $1 ORDER BY cd.fecha_agregado DESC`,
        [clienteId]
    );
    // Cada línea lleva su promoción vigente y el precio con descuento.
    const promos = await promocionesVigentes();
    res.json(result.rows.map((r) => {
        const m = mejorPromocion({ id: r.producto_id, categoria_id: r.categoria_id, precio: r.precio }, promos);
        return { ...r, promocion: m ? { id: m.promo.id, nombre: m.promo.nombre } : null,
                 descuento_unitario: m ? m.descuento_unitario : 0,
                 precio_final: redondear(Number(r.precio) - (m ? m.descuento_unitario : 0)) };
    }));
}));

const agregarAlCarrito = asyncRoute(async (req, res) => {
    const cliente_id = req.cliente.id;
    const producto_id = Number(req.body.producto_id);
    const cantidad = Math.floor(Number(req.body.cantidad ?? 1));
    if (!producto_id) return res.status(400).json({ message: 'Falta el producto' });
    if (!(cantidad > 0)) return res.status(400).json({ message: 'La cantidad debe ser mayor a cero' });
    // Un plan que ya no se ofrece (b12) no se puede elegir en partidas nuevas.
    const gPedido = planGarantia(req.body.garantia);
    const gClave = gPedido.ofrecer === false ? 'none' : gPedido.clave;

    const prod = await pool.query('SELECT precio, stock, nombre FROM productos WHERE id = $1 AND activo = true', [producto_id]);
    if (prod.rows.length === 0) return res.status(404).json({ message: 'Producto no encontrado' });
    const precio = prod.rows[0].precio;
    const carrito = await carritoDe(pool, cliente_id);

    const existente = await pool.query(
        'SELECT id, cantidad, garantia_clave FROM carrito_detalle WHERE carrito_id = $1 AND producto_id = $2',
        [carrito.id, producto_id]
    );
    // No se aparta más de lo que hay en inventario.
    const yaEnCarrito = existente.rows.length ? existente.rows[0].cantidad : 0;
    const disponible = Number(prod.rows[0].stock);
    if (disponible <= 0) return res.status(400).json({ message: `"${prod.rows[0].nombre}" está agotado` });
    if (yaEnCarrito + cantidad > disponible) {
        return res.status(400).json({ message: yaEnCarrito
            ? `Solo hay ${disponible} disponibles y ya tienes ${yaEnCarrito} en tu carrito`
            : `Solo hay ${disponible} disponibles` });
    }
    let item;
    if (existente.rows.length > 0) {
        const row = existente.rows[0];
        const nuevaCantidad = row.cantidad + cantidad;
        // si se pidió una garantía explícita se toma esa; si no, se conserva la que ya tenía
        const claveFinal = (gClave !== 'none') ? gClave : row.garantia_clave;
        const pf = planGarantia(claveFinal);
        item = await pool.query(
            `UPDATE carrito_detalle SET cantidad = $1, precio_unitario = $2, garantia_clave = $3, garantia_plan = $4,
                 garantia_meses = $5, garantia_costo = $6 WHERE id = $7 RETURNING *`,
            [nuevaCantidad, precio, claveFinal, pf.meses ? pf.label : null, pf.meses, costoGarantia(precio, claveFinal) * nuevaCantidad, row.id]
        );
    } else {
        const gPlan = planGarantia(gClave);
        item = await pool.query(
            `INSERT INTO carrito_detalle (carrito_id, producto_id, cantidad, precio_unitario, garantia_clave, garantia_plan, garantia_meses, garantia_costo)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
            [carrito.id, producto_id, cantidad, precio, gClave, gPlan.meses ? gPlan.label : null, gPlan.meses, costoGarantia(precio, gClave) * cantidad]
        );
    }
    await pool.query(`UPDATE carrito SET estado = 'activo' WHERE id = $1`, [carrito.id]);
    res.status(201).json({ message: 'Agregado al carrito', item: item.rows[0] });
});
app.post('/api/carrito', agregarAlCarrito);
app.post('/api/carrito/agregar', agregarAlCarrito);

const actualizarItemCarrito = asyncRoute(async (req, res) => {
    const cur = await pool.query(
        `SELECT cd.id, cd.cantidad, cd.garantia_clave, p.precio, p.stock, p.activo, p.nombre
         FROM carrito_detalle cd
         JOIN carrito ca ON ca.id = cd.carrito_id
         JOIN productos p ON p.id = cd.producto_id
         WHERE cd.id = $1 AND ca.cliente_id = $2`,
        [req.params.id, req.cliente.id]
    );
    if (cur.rows.length === 0) return res.status(404).json({ message: 'Ítem no encontrado en tu carrito' });
    const row = cur.rows[0];
    if (!row.activo) return res.status(400).json({ message: `"${row.nombre}" ya no está a la venta; quítalo de tu carrito` });
    const cantidad = req.body.cantidad !== undefined ? Math.max(1, Math.floor(Number(req.body.cantidad) || 1)) : row.cantidad;
    if (req.body.cantidad !== undefined && cantidad > Number(row.stock)) {
        return res.status(400).json({ message: `Solo hay ${row.stock} disponibles` });
    }
    const gClave = req.body.garantia !== undefined ? planGarantia(req.body.garantia).clave : row.garantia_clave;
    const pf = planGarantia(gClave);
    await pool.query(
        `UPDATE carrito_detalle SET cantidad = $1, precio_unitario = $2, garantia_clave = $3, garantia_plan = $4,
             garantia_meses = $5, garantia_costo = $6 WHERE id = $7`,
        [cantidad, row.precio, gClave, pf.meses ? pf.label : null, pf.meses, costoGarantia(row.precio, gClave) * cantidad, req.params.id]
    );
    res.json({ message: 'Carrito actualizado' });
});
app.put('/api/carrito/item/:id', actualizarItemCarrito);
app.put('/api/carrito/:id', actualizarItemCarrito);

async function vaciarCarrito(db, clienteId) {
    await db.query(
        `DELETE FROM carrito_detalle WHERE carrito_id IN (SELECT id FROM carrito WHERE cliente_id = $1)`, [clienteId]);
}
app.delete('/api/carrito/vaciar/:clienteId', asyncRoute(async (req, res) => {
    if (String(req.params.clienteId) !== String(req.cliente.id)) return res.status(403).json({ message: 'Ese carrito no es de tu cuenta' });
    await vaciarCarrito(pool, req.cliente.id);
    res.json({ message: 'Carrito vaciado' });
}));
app.delete('/api/carrito', asyncRoute(async (req, res) => {
    await vaciarCarrito(pool, req.cliente.id);
    res.json({ message: 'Carrito vaciado' });
}));

const quitarItemCarrito = asyncRoute(async (req, res) => {
    await pool.query(
        `DELETE FROM carrito_detalle WHERE id = $1 AND carrito_id IN (SELECT id FROM carrito WHERE cliente_id = $2)`,
        [req.params.id, req.cliente.id]);
    res.json({ message: 'Producto eliminado del carrito' });
});
app.delete('/api/carrito/item/:id', quitarItemCarrito);
app.delete('/api/carrito/:id', quitarItemCarrito);

// =========================================================
// PEDIDOS (checkout + seguimiento)
// =========================================================

// Aplica el "cobro" de un pedido al Club: otorga puntos ganados, actualiza
// las métricas del cliente y su etapa CRM. Se usa al pagar con tarjeta (al
// instante) o al registrar el pago de un pedido SPEI / en tienda.
// opciones.metricas = false cuando el UPDATE de estado del pedido ya va a
// disparar el trigger trg_pedido_metricas (así no se cuenta dos veces).
async function aplicarCobroPedido(client, pedido, opciones = {}) {
    const sumarMetricas = opciones.metricas !== false;
    const cliente_id = pedido.cliente_id;
    // Los puntos se ganan sobre lo que se pagó por los productos (ya con promociones).
    const subtotal = Math.max(0, Number(pedido.subtotal) - Number(pedido.descuento_promocion || 0) - Number(pedido.descuento_cupon || 0));
    const total = Number(pedido.total);
    const m = await client.query(
        'SELECT COALESCE(valor_total_compras,0) AS gasto, COALESCE(total_compras,0) AS compras FROM metricas_clientes WHERE cliente_id = $1',
        [cliente_id]
    );
    const { actual: nivel } = nivelRecompensas(m.rows[0]?.gasto || 0, m.rows[0]?.compras || 0);
    const puntos_ganados = puntosPorCompra(subtotal, nivel);
    if (puntos_ganados > 0) {
        await client.query('UPDATE clientes SET puntos = puntos + $1 WHERE id = $2', [puntos_ganados, cliente_id]);
        await client.query(
            `INSERT INTO movimientos_puntos (cliente_id, tipo, puntos, motivo, pedido_id) VALUES ($1,'ganado',$2,$3,$4)`,
            [cliente_id, puntos_ganados, `Compra ${pedido.numero_orden} (nivel ${nivel.nombre})`, pedido.id]
        );
    }
    if (sumarMetricas) await client.query(
        `INSERT INTO metricas_clientes (cliente_id, total_compras, valor_total_compras, ticket_promedio)
         VALUES ($1, 1, $2, $2)
         ON CONFLICT (cliente_id) DO UPDATE SET
             total_compras       = metricas_clientes.total_compras + 1,
             valor_total_compras = metricas_clientes.valor_total_compras + $2,
             ticket_promedio     = (metricas_clientes.valor_total_compras + $2) / (metricas_clientes.total_compras + 1)`,
        [cliente_id, total]
    );
    await client.query(
        `UPDATE clientes SET etapa_crm = CASE WHEN etapa_crm = 'Prospecto' THEN 'Activo' ELSE etapa_crm END WHERE id = $1`,
        [cliente_id]
    );
    return puntos_ganados;
}

// Estados en los que el pedido ya contó como compra en metricas_clientes
// (ver trigger trg_pedido_metricas y aplicarCobroPedido).
const ESTADOS_COBRADOS = ['confirmado', 'procesando', 'enviado', 'entregado'];

// Cancela un pedido (de la tienda o del ERP) y deshace todo lo que
// generó, en la transacción de `client`:
//   - regresa el stock y registra un movimiento de entrada por producto,
//   - cancela sus garantías,
//   - devuelve los puntos que el cliente canjeó en él,
//   - quita los puntos que ganó con él y lo resta de sus métricas CRM.
// Así el inventario del SCM y los reportes del ERP no se desajustan.
// Procesos internos (ERP): deja en la bitácora de la orden cada paso que
// vivió (lo automático y lo que hizo alguien del equipo).
async function registrarProceso(db, pedidoId, paso, descripcion, { usuarioId = null, automatico = true } = {}) {
    await db.query(
        `INSERT INTO procesos_erp (pedido_id, paso, descripcion, automatico, usuario_id) VALUES ($1,$2,$3,$4,$5)`,
        [pedidoId, paso, String(descripcion).slice(0, 300), automatico, usuarioId]
    );
}

async function cancelarPedido(client, pedido, { usuarioId = null } = {}) {
    if (pedido.estado === 'cancelado') throw new Error('El pedido ya está cancelado');
    if (['enviado', 'entregado'].includes(pedido.estado)) {
        throw new Error('El pedido ya salió del almacén; regístralo como devolución (movimiento de entrada) en lugar de cancelarlo');
    }
    // Pagado con PayPal: se revisa desde el inicio que se pueda reembolsar,
    // pero el reembolso real se hace al final, cuando todo lo demás (factura
    // ante el SAT, stock, puntos) ya salió bien. Si se hiciera primero y algo
    // fallara después, el dinero ya estaría devuelto con el pedido vigente.
    const ppCobro = (pedido.metodo_tipo === 'paypal' && pedido.pago_estado === 'pagado')
        ? (await client.query(`SELECT * FROM pagos_paypal WHERE pedido_id = $1 AND estado = 'capturada' FOR UPDATE`, [pedido.id])).rows[0]
        : null;
    if (ppCobro && !paypal.configurado()) throw new Error('No se puede reembolsar: PayPal no está configurado en el servidor');
    // Si el pedido ya tenía factura, se cancela ante el SAT (motivo 03: la
    // operación no se llevó a cabo). Si el PAC no lo acepta, no se cancela el pedido.
    const fac = (await client.query(`SELECT * FROM facturas WHERE pedido_id = $1 AND estado = 'timbrada' FOR UPDATE`, [pedido.id])).rows[0];
    if (fac) {
        if (!facturama.configurado()) throw new Error('El pedido tiene factura y no se puede cancelar ante el SAT: falta configurar la facturación');
        const rc = await facturama.cancelar(fac.facturama_id, '03');
        await client.query('UPDATE facturas SET estado = $2, motivo_cancelacion = $3 WHERE id = $1', [fac.id, rc.estado === 'canceled' ? 'cancelada' : 'cancelando', '03']);
    }
    const items = await client.query('SELECT producto_id, cantidad FROM pedido_items WHERE pedido_id = $1', [pedido.id]);
    for (const it of items.rows) {
        await client.query('UPDATE productos SET stock = stock + $1 WHERE id = $2', [it.cantidad, it.producto_id]);
        await client.query(
            `INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, motivo, usuario_id) VALUES ($1,'entrada',$2,$3,$4)`,
            [it.producto_id, it.cantidad, `Cancelación de pedido ${pedido.numero_orden}`, usuarioId]
        );
    }
    await client.query(`UPDATE garantias SET estado = 'cancelada' WHERE pedido_id = $1 AND estado = 'activa'`, [pedido.id]);
    // El cupón usado en el pedido vuelve a estar disponible (si no ha vencido, se puede usar otra vez).
    await cupones.liberarDePedido(client, pedido.id);

    // Puntos canjeados (el descuento se retuvo al crear el pedido): se devuelven.
    const canjeados = Math.round(Number(pedido.descuento || 0) / VALOR_PUNTO);
    if (canjeados > 0) {
        await client.query('UPDATE clientes SET puntos = puntos + $1 WHERE id = $2', [canjeados, pedido.cliente_id]);
        await client.query(
            `INSERT INTO movimientos_puntos (cliente_id, tipo, puntos, motivo, pedido_id) VALUES ($1,'ajuste',$2,$3,$4)`,
            [pedido.cliente_id, canjeados, `Devolución por cancelar ${pedido.numero_orden}`, pedido.id]
        );
    }
    // Puntos ganados con este pedido: se retiran COMPLETOS aunque el saldo
    // quede en negativo. Si no, alguien podría comprar, gastar esos puntos
    // en otra compra y luego cancelar la primera para quedárselos. Un saldo
    // negativo no se puede canjear y se compensa con las siguientes compras.
    const g = await client.query(
        `SELECT COALESCE(SUM(puntos),0)::int AS n FROM movimientos_puntos WHERE pedido_id = $1 AND tipo = 'ganado'`,
        [pedido.id]
    );
    const ganados = g.rows[0].n;
    if (ganados > 0) {
        await client.query('UPDATE clientes SET puntos = puntos - $1 WHERE id = $2', [ganados, pedido.cliente_id]);
        await client.query(
            `INSERT INTO movimientos_puntos (cliente_id, tipo, puntos, motivo, pedido_id) VALUES ($1,'ajuste',$2,$3,$4)`,
            [pedido.cliente_id, -ganados, `Puntos retirados por cancelar ${pedido.numero_orden}`, pedido.id]
        );
    }
    // Si ya contaba como compra, se resta de las métricas del cliente.
    if (ESTADOS_COBRADOS.includes(pedido.estado)) {
        await client.query(
            `UPDATE metricas_clientes SET
                 total_compras       = GREATEST(total_compras - 1, 0),
                 valor_total_compras = GREATEST(valor_total_compras - $2, 0),
                 ticket_promedio     = CASE WHEN total_compras - 1 > 0
                                            THEN GREATEST(valor_total_compras - $2, 0) / (total_compras - 1) ELSE 0 END
             WHERE cliente_id = $1`,
            [pedido.cliente_id, Number(pedido.total)]
        );
        // Si era su única compra, vuelve a Prospecto (pasó a Activo por ella).
        await client.query(
            `UPDATE clientes SET etapa_crm = 'Prospecto'
             WHERE id = $1 AND etapa_crm = 'Activo'
               AND COALESCE((SELECT total_compras FROM metricas_clientes WHERE cliente_id = $1), 0) = 0`,
            [pedido.cliente_id]
        );
    }
    // Pagado con el monedero: se reembolsa el total al monedero.
    let reembolso_monedero = 0;
    if (pedido.metodo_tipo === 'monedero' && pedido.pago_estado === 'pagado' && pedido.cliente_id) {
        const mon = await monederoDe(client, pedido.cliente_id, { bloquear: true });
        await moverMonedero(client, mon, { tipo: 'reembolso', monto: Number(pedido.total), concepto: `Reembolso por cancelar ${pedido.numero_orden}`, pedidoId: pedido.id, usuarioId });
        reembolso_monedero = Number(pedido.total);
    }
    // Último paso: el reembolso real en PayPal. Si PayPal no lo acepta, la
    // transacción se deshace y el pedido sigue como estaba.
    let reembolso_paypal = null;
    if (ppCobro) {
        const r = await paypal.reembolsar(ppCobro.captura_id, { nota: `Cancelación del pedido ${pedido.numero_orden}`, requestId: `kz-ref-${ppCobro.id}` });
        await client.query(`UPDATE pagos_paypal SET estado = 'reembolsada', reembolso_id = $2 WHERE id = $1`, [ppCobro.id, r.id]);
        reembolso_paypal = { monto: Number(ppCobro.monto), id: r.id };
    }
    await client.query(`UPDATE pedidos SET estado = 'cancelado' WHERE id = $1`, [pedido.id]);
    // Órdenes de PayPal que se crearon y nadie pagó: ya no se pueden cobrar
    await client.query(`UPDATE pagos_paypal SET estado = 'vencida' WHERE pedido_id = $1 AND estado = 'creada'`, [pedido.id]);
    return { canjeados, ganados, productos: items.rows.length, reembolso_monedero, reembolso_paypal };
}

// Marca como pagado un pedido cobrado con PayPal (al capturar o cuando un
// pago en revisión se completa). Debe ir dentro de una transacción.
async function confirmarPedidoPayPal(client, p, pp, cap) {
    await client.query(`UPDATE pagos_paypal SET captura_id = $2, estado = 'capturada', pagador_correo = COALESCE($3, pagador_correo) WHERE id = $1`,
        [pp.id, cap.captura_id, cap.pagador ? cap.pagador.correo : null]);
    await client.query(
        `UPDATE pedidos SET pago_estado = 'pagado', estado = 'confirmado', fecha_confirmacion = COALESCE(fecha_confirmacion, CURRENT_TIMESTAMP),
             pago_referencia = $2, pago_comprobante = $2, pago_vence = NULL
         WHERE id = $1`, [p.id, cap.captura_id]);
    const puntos_ganados = await aplicarCobroPedido(client, p, { metricas: false });
    await registrarProceso(client, p.id, 'pago', `Pago con PayPal confirmado (${cap.captura_id})${puntos_ganados ? `, +${puntos_ganados} puntos` : ''}`, { automatico: true });
    return puntos_ganados;
}
// Abona al monedero una recarga cobrada con PayPal.
async function abonarRecargaPayPal(client, monedero, pp, cap) {
    await client.query(`UPDATE pagos_paypal SET captura_id = $2, estado = 'capturada', pagador_correo = COALESCE($3, pagador_correo) WHERE id = $1`,
        [pp.id, cap.captura_id, cap.pagador ? cap.pagador.correo : null]);
    return moverMonedero(client, monedero, { tipo: 'recarga', monto: Number(pp.monto), concepto: 'Recarga con PayPal', metodo: 'paypal', referencia: cap.captura_id });
}

// Pagos que PayPal dejó "en revisión" (PENDING). Se consultan cada minuto:
//   - si se completó: se confirma el pedido o se abona la recarga; si el
//     pedido se canceló mientras tanto, se reembolsa el cobro.
//   - si PayPal lo rechazó: el pago queda fallido y el pedido vuelve a tener
//     plazo de pago (o vence) para pagarlo de otra forma.
const ESTADOS_FINALES_PAYPAL = ['DECLINED', 'FAILED', 'VOIDED', 'REFUNDED', 'PARTIALLY_REFUNDED'];
async function conciliarPayPalPendientes() {
    if (!paypal.configurado()) return 0;
    const pend = await pool.query(`SELECT id FROM pagos_paypal WHERE estado = 'pendiente' AND captura_id IS NOT NULL ORDER BY id LIMIT 20`);
    let n = 0;
    for (const { id } of pend.rows) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const pp = (await client.query(`SELECT * FROM pagos_paypal WHERE id = $1 AND estado = 'pendiente' FOR UPDATE`, [id])).rows[0];
            if (!pp) { await client.query('ROLLBACK'); continue; }
            const cap = await paypal.verCaptura(pp.captura_id);
            if (cap.estado === 'PENDING') { await client.query('ROLLBACK'); continue; }
            const ref = pp.tipo === 'pedido' ? `pedido-${pp.pedido_id}` : (pp.detalle || {}).referencia;
            const coincide = cap.referencia === ref && cap.moneda === pp.moneda && Math.abs(Number(cap.monto) - Number(pp.monto)) < 0.005;
            if (cap.estado === 'COMPLETED' && pp.tipo === 'pedido') {
                const p = (await client.query('SELECT * FROM pedidos WHERE id = $1 FOR UPDATE', [pp.pedido_id])).rows[0];
                if (p && coincide && p.estado !== 'cancelado' && p.pago_estado !== 'pagado') {
                    await confirmarPedidoPayPal(client, p, pp, cap);
                } else {
                    // Pedido cancelado, ya pagado por otro medio o monto distinto: se devuelve.
                    const r = await paypal.reembolsar(cap.captura_id, { nota: 'El pedido ya no estaba disponible', requestId: `kz-ref-pend-${pp.id}` });
                    await client.query(`UPDATE pagos_paypal SET estado = 'capturada' WHERE id = $1`, [pp.id]);
                    await client.query(`UPDATE pagos_paypal SET estado = 'reembolsada', reembolso_id = $2, detalle = COALESCE(detalle, '{}'::jsonb) || $3 WHERE id = $1`,
                        [pp.id, r.id, JSON.stringify({ motivo: !p ? 'pedido_inexistente' : !coincide ? 'monto_distinto' : p.estado === 'cancelado' ? 'pedido_cancelado' : 'ya_pagado' })]);
                    if (p) await registrarProceso(client, p.id, 'pago', `PayPal completó un pago en revisión que ya no correspondía; se reembolsó (${cap.captura_id})`, { automatico: true });
                }
            } else if (cap.estado === 'COMPLETED' && pp.tipo === 'recarga') {
                if (coincide) {
                    const m = await monederoDe(client, pp.cliente_id, { bloquear: true });
                    await abonarRecargaPayPal(client, m, pp, cap);
                } else {
                    const r = await paypal.reembolsar(cap.captura_id, { nota: 'Recarga no coincidió', requestId: `kz-ref-pend-${pp.id}` });
                    await client.query(`UPDATE pagos_paypal SET estado = 'capturada' WHERE id = $1`, [pp.id]);
                    await client.query(`UPDATE pagos_paypal SET estado = 'reembolsada', reembolso_id = $2 WHERE id = $1`, [pp.id, r.id]);
                }
            } else if (ESTADOS_FINALES_PAYPAL.includes(cap.estado)) {
                await client.query(`UPDATE pagos_paypal SET estado = 'fallida', detalle = COALESCE(detalle, '{}'::jsonb) || $2 WHERE id = $1`,
                    [pp.id, JSON.stringify({ estado_final: cap.estado })]);
                if (pp.tipo === 'pedido') {
                    await client.query(`UPDATE pedidos SET pago_vence = CURRENT_TIMESTAMP + INTERVAL '60 minutes'
                                        WHERE id = $1 AND estado = 'pendiente' AND pago_estado = 'pendiente'`, [pp.pedido_id]);
                    await registrarProceso(client, pp.pedido_id, 'pago', `PayPal rechazó el pago que estaba en revisión (${cap.estado}); el pedido tiene 60 minutos para pagarse de otra forma`, { automatico: true });
                }
            } else { await client.query('ROLLBACK'); continue; }
            await client.query('COMMIT');
            n++;
        } catch (e) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('PayPal en revisión', id, '->', e.message);
        } finally { client.release(); }
    }
    return n;
}

// Regresa al carrito del cliente los productos de un pedido que se va a
// cancelar sin haberse pagado (con la misma garantía). Se suman a lo que ya
// tenga en el carrito, sin pasar de las existencias (el stock del pedido ya
// se liberó al cancelarlo). Devuelve cuántas líneas regresaron.
async function regresarAlCarrito(client, pedido) {
    if (!pedido.cliente_id) return 0;
    const items = (await client.query(
        `SELECT pi.producto_id, pi.cantidad, pi.garantia_meses, p.precio, p.stock, p.activo
           FROM pedido_items pi JOIN productos p ON p.id = pi.producto_id WHERE pi.pedido_id = $1`, [pedido.id])).rows;
    const carrito = await carritoDe(client, pedido.cliente_id);
    let n = 0;
    for (const it of items) {
        if (!it.activo || Number(it.stock) <= 0) continue;
        const plan = PLANES_GARANTIA.find((g) => g.meses === Number(it.garantia_meses)) || PLANES_GARANTIA[0];
        const ya = (await client.query('SELECT id, cantidad FROM carrito_detalle WHERE carrito_id = $1 AND producto_id = $2', [carrito.id, it.producto_id])).rows[0];
        const cant = Math.min(Number(it.stock), Number(it.cantidad) + (ya ? Number(ya.cantidad) : 0));
        const costo = costoGarantia(it.precio, plan.clave) * cant;
        if (ya) {
            await client.query(`UPDATE carrito_detalle SET cantidad = $2, precio_unitario = $3, garantia_clave = $4, garantia_plan = $5, garantia_meses = $6, garantia_costo = $7 WHERE id = $1`,
                [ya.id, cant, it.precio, plan.clave, plan.meses ? plan.label : null, plan.meses, costo]);
        } else {
            await client.query(`INSERT INTO carrito_detalle (carrito_id, producto_id, cantidad, precio_unitario, garantia_clave, garantia_plan, garantia_meses, garantia_costo)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [carrito.id, it.producto_id, cant, it.precio, plan.clave, plan.meses ? plan.label : null, plan.meses, costo]);
        }
        n++;
    }
    if (n) await client.query(`UPDATE carrito SET estado = 'activo' WHERE id = $1`, [carrito.id]);
    return n;
}

// Pedidos con pago pendiente (SPEI, pago en tienda o transferencia del ERP)
// cuyo plazo de pago ya venció: se cancelan solos para liberar el stock
// apartado. Usa la misma rutina que una cancelación manual (stock,
// movimientos, garantías y puntos) y deja nota y bitácora en la orden.
async function cancelarPagosVencidos() {
    const vencidos = await pool.query(
        `SELECT id FROM pedidos WHERE estado = 'pendiente' AND pago_estado = 'pendiente'
           AND pago_vence IS NOT NULL AND pago_vence < CURRENT_TIMESTAMP`);
    let n = 0;
    for (const { id } of vencidos.rows) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const r = await client.query(
                `SELECT * FROM pedidos WHERE id = $1 AND estado = 'pendiente' AND pago_estado = 'pendiente' FOR UPDATE`, [id]);
            if (!r.rows.length) { await client.query('ROLLBACK'); continue; }
            await cancelarPedido(client, r.rows[0]);
            // De la tienda en línea: los productos vuelven al carrito del cliente
            // para que pueda pagarlos de otra forma sin buscarlos otra vez.
            if (r.rows[0].origen !== 'erp') await regresarAlCarrito(client, r.rows[0]);
            await client.query(
                `UPDATE pedidos SET notas = CONCAT_WS(' · ', NULLIF(notas, ''), 'Cancelado automáticamente: venció el plazo de pago') WHERE id = $1`, [id]);
            await registrarProceso(client, id, 'cancelacion', 'Cancelada automáticamente: venció el plazo de pago y se liberó el stock apartado');
            await client.query('COMMIT');
            n++;
        } catch (e) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('Pago vencido', id, '->', e.message);
        } finally { client.release(); }
    }
    return n;
}

// Tareas que corren cada minuto: reabasto automático y pagos vencidos.
// =========================================================
// AVISOS POR CORREO (según las preferencias del cliente)
//   boletin          -> promociones nuevas (una vez por promoción, al empezar)
//   ofertas          -> un favorito bajó de precio o entró en promoción
//   stock_favoritos  -> un favorito agotado volvió a tener existencias
//   estado_pedidos   -> pedido recibido y cada cambio de estado (activado
//                       por defecto; el cliente lo puede apagar)
// Se revisan cada minuto, así cubren cualquier forma en que cambie un
// precio, el stock o un pedido (panel, ERP, SCM, reabasto…). Solo se
// mandan con Gmail configurado y a correos confirmados.
// =========================================================
const PREF_TEXTO = {
    boletin: 'el boletín de promociones', ofertas: 'los avisos de bajas de precio de tus favoritos',
    stock_favoritos: 'los avisos de favoritos disponibles', estado_pedidos: 'los avisos de tus pedidos',
    todo: 'todos los correos de promociones y avisos',
};
const bajaUrlDe = (req0, token, tipo) => `${urlBase(req0)}/baja?t=${encodeURIComponent(token)}&tipo=${tipo}`;
// En tareas periódicas no hay petición: se usa URL_PUBLICA o localhost.
function urlBase(req0) {
    if (req0) return urlPublica(req0);
    const base = (process.env.URL_PUBLICA || '').trim().replace(/\/+$/, '');
    if (/^https?:\/\/[^\s/]+/.test(base)) return base;
    return origenDe(MDNS_NOMBRE || 'localhost');
}
const precioTxt = (n) => { const v = Number(n); return '$' + v.toLocaleString('es-MX', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 }); };
const escH = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Tabla de productos dentro del correo (nombre, precio antes / ahora, enlace)
function tablaProductosCorreo(items) {
    const base = urlBase(null);
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 18px;border-collapse:separate;border-spacing:0 8px">${items.map((p) => `
        <tr><td style="padding:12px 14px;background:${KZ.panel2};border:1px solid ${KZ.linea};border-right:0;border-radius:10px 0 0 10px">
            <a href="${base}/index.html#producto-${Number(p.id)}" style="color:#ffffff;font-weight:bold;text-decoration:none">${escH(p.nombre)}</a>
            ${p.nota ? `<div style="margin-top:3px;font-size:12px;color:${KZ.exito}">${escH(p.nota)}</div>` : ''}
        </td><td align="right" style="padding:12px 14px;background:${KZ.panel2};border:1px solid ${KZ.linea};border-left:0;border-radius:0 10px 10px 0;white-space:nowrap">
            ${p.antes && Number(p.antes) > Number(p.ahora) ? `<span style="color:${KZ.suave};text-decoration:line-through;font-size:13px">${precioTxt(p.antes)}</span><br>` : ''}
            <strong style="font-family:${KZ.mono};font-size:16px;color:${KZ.acentoClaro}">${precioTxt(p.ahora)}</strong>
        </td></tr>`).join('')}</table>`;
}
// Clientes que pueden recibir avisos: correo confirmado y cuenta activa.
const CLIENTE_AVISABLE = `c.estado_cliente = 'activo' AND c.correo IS NOT NULL AND c.correo_verificado = TRUE`;

// --- Boletín: cada promoción se anuncia una sola vez, cuando empieza ---
async function avisarPromocionesNuevas() {
    const promos = await promocionesVigentes();
    const nuevas = promos.filter((p) => !p.boletin_enviado);
    if (!nuevas.length) return;
    const subs = await pool.query(
        `SELECT c.id, c.nombre, c.correo, c.token_baja FROM clientes c
         WHERE ${CLIENTE_AVISABLE} AND COALESCE((c.preferencias->>'boletin')::boolean, FALSE)`);
    const prods = await pool.query('SELECT id, nombre, precio, categoria_id FROM productos WHERE activo = TRUE AND stock > 0 ORDER BY destacado DESC, precio DESC');
    for (const pr of nuevas) {
        // Se marca primero: si el envío falla, el despachador lo reintenta,
        // pero la promoción no se vuelve a anunciar.
        const marca = await pool.query('UPDATE promociones SET boletin_enviado = CURRENT_TIMESTAMP WHERE id = $1 AND boletin_enviado IS NULL RETURNING id', [pr.id]);
        if (!marca.rows[0] || !subs.rows.length) continue;
        const aplica = prods.rows.filter((p) => pr.ids.has(Number(p.id))).slice(0, 4)
            .map((p) => ({ id: p.id, nombre: p.nombre, antes: p.precio, ahora: redondear(Number(p.precio) - descuentoPromo(pr, p.precio)) }));
        const desc = pr.tipo_descuento === 'porcentaje' ? `${Number(pr.valor)}% de descuento` : `${precioTxt(pr.valor)} de descuento`;
        const donde = dondePromo(pr);
        const hasta = new Date(pr.fecha_fin).toLocaleDateString('es-MX', { day: 'numeric', month: 'long' });
        const url = pr.productos === 1 && pr.producto_id ? `${urlBase(null)}/index.html#producto-${pr.producto_id}` : `${urlBase(null)}/index.html?promo=${pr.id}`;
        for (const c of subs.rows) {
            await enviarCorreo(pool, {
                para: c.correo, tipo: 'boletin', cliente_id: c.id,
                asunto: `${pr.nombre}: ${desc} ${donde}`,
                cuerpo: `Hola ${c.nombre.split(' ')[0]}:\n\nEmpezó la promoción ${pr.nombre}: ${desc} ${donde}, hasta el ${hasta}.`
                    + (pr.descripcion ? `\n\n${pr.descripcion}` : '')
                    + (aplica.length ? `\n\nAlgunos productos:\n${aplica.map((p) => `- ${p.nombre}: ${precioTxt(p.ahora)} (antes ${precioTxt(p.antes)})`).join('\n')}` : ''),
                extraHtml: aplica.length ? tablaProductosCorreo(aplica) : '',
                boton: { texto: 'Ver la promoción', url },
                bajaUrl: bajaUrlDe(null, c.token_baja, 'boletin'),
            });
        }
        console.log(`Boletín: promoción "${pr.nombre}" anunciada a ${subs.rows.length} cliente(s).`);
    }
}

// --- Favoritos: bajas de precio y vuelta de existencias ---
// Solo se revisan los favoritos cuando algo pudo cambiar: el catálogo
// (precio, stock, una compra) o las promociones vigentes. Antes se
// recorrían todos los favoritos cada minuto aunque nada hubiera pasado.
let huellaFavoritos = null;
async function avisarFavoritos() {
    const promosAhora = await promocionesVigentes();
    const huella = versionCatalogo + '|' + promosAhora.map((x) => x.id).join(',');
    if (huella === huellaFavoritos) return;
    huellaFavoritos = huella;
    const r = await pool.query(
        `SELECT f.id AS fav_id, f.precio_aviso, f.agotado_aviso, c.id AS cliente_id, c.nombre AS cliente_nombre, c.correo, c.token_baja,
                COALESCE((c.preferencias->>'ofertas')::boolean, FALSE) AS quiere_ofertas,
                COALESCE((c.preferencias->>'stock_favoritos')::boolean, FALSE) AS quiere_stock,
                p.id, p.nombre, p.precio, p.categoria_id, p.stock
         FROM favoritos f JOIN clientes c ON c.id = f.cliente_id JOIN productos p ON p.id = f.producto_id
         WHERE ${CLIENTE_AVISABLE} AND p.activo = TRUE`);
    if (!r.rows.length) return;
    const porCliente = new Map();
    const precios = [], agotados = [], disponibles = [];   // cambios que se guardan de una sola vez
    for (const f of decorarPrecios(r.rows, promosAhora)) {
        const ahora = Number(f.precio_final);
        const cambios = [];
        // Precio: la primera vez solo se toma de referencia
        if (f.precio_aviso == null || ahora > Number(f.precio_aviso)) {
            precios.push([f.fav_id, ahora]);
        } else if (ahora < Number(f.precio_aviso) - 0.009) {
            precios.push([f.fav_id, ahora]);
            if (f.quiere_ofertas && f.stock > 0) cambios.push({ tipo: 'precio', id: f.id, nombre: f.nombre, antes: f.precio_aviso, ahora,
                nota: f.promocion ? `Promoción ${f.promocion.nombre}` : 'Bajó de precio' });
        }
        // Existencias: se recuerda que estaba agotado y se avisa al volver
        if (f.stock <= 0 && !f.agotado_aviso) agotados.push(f.fav_id);
        else if (f.stock > 0 && f.agotado_aviso) {
            disponibles.push(f.fav_id);
            if (f.quiere_stock) cambios.push({ tipo: 'stock', id: f.id, nombre: f.nombre, ahora, nota: `De nuevo disponible (${f.stock} en existencia)` });
        }
        if (!cambios.length) continue;
        if (!porCliente.has(f.cliente_id)) porCliente.set(f.cliente_id, { c: f, items: [] });
        porCliente.get(f.cliente_id).items.push(...cambios);
    }
    if (precios.length) await pool.query(
        `UPDATE favoritos f SET precio_aviso = v.precio FROM unnest($1::int[], $2::numeric[]) AS v(id, precio) WHERE f.id = v.id`,
        [precios.map((x) => x[0]), precios.map((x) => x[1])]);
    if (agotados.length) await pool.query('UPDATE favoritos SET agotado_aviso = TRUE WHERE id = ANY($1)', [agotados]);
    if (disponibles.length) await pool.query('UPDATE favoritos SET agotado_aviso = FALSE WHERE id = ANY($1)', [disponibles]);
    for (const { c, items } of porCliente.values()) {
        const precio = items.filter((i) => i.tipo === 'precio');
        const stock = items.filter((i) => i.tipo === 'stock');
        const asunto = precio.length && !stock.length
            ? (precio.length === 1 ? `Bajó de precio: ${precio[0].nombre}` : `${precio.length} de tus favoritos bajaron de precio`)
            : !precio.length ? (stock.length === 1 ? `Ya hay existencias: ${stock[0].nombre}` : `${stock.length} de tus favoritos ya están disponibles`)
            : 'Novedades en tus favoritos';
        await enviarCorreo(pool, {
            para: c.correo, tipo: 'favoritos', cliente_id: c.cliente_id, asunto,
            cuerpo: `Hola ${c.cliente_nombre.split(' ')[0]}:\n\nHay novedades en productos que guardaste en tus favoritos:\n\n`
                + items.map((i) => `- ${i.nombre}: ${precioTxt(i.ahora)}${i.antes ? ` (antes ${precioTxt(i.antes)})` : ''} · ${i.nota}`).join('\n')
                + '\n\nLos precios y existencias pueden cambiar; se respetan los del momento de tu compra.',
            extraHtml: tablaProductosCorreo(items),
            boton: { texto: 'Ver mis favoritos', url: `${urlBase(null)}/favoritos.html` },
            bajaUrl: bajaUrlDe(null, c.token_baja, precio.length ? 'ofertas' : 'stock_favoritos'),
        });
    }
}

// --- Pedidos: recibido y cada cambio de estado ---
const TEXTO_ESTADO_PEDIDO = {
    pendiente: ['Recibimos tu pedido', 'Lo apartamos y queda esperando tu pago. En cuanto se confirme lo preparamos.'],
    confirmado: ['Tu pedido está confirmado', 'Ya quedó pagado y lo estamos preparando.'],
    procesando: ['Estamos preparando tu pedido', 'Lo estamos empacando para enviarlo.'],
    enviado: ['Tu pedido va en camino', 'Ya salió de nuestro almacén rumbo a tu dirección.'],
    entregado: ['Tu pedido fue entregado', '¡Gracias por tu compra! Si algo no está bien, escríbenos desde Soporte.'],
    cancelado: ['Tu pedido se canceló', 'Si ya lo habías pagado, el reembolso se procesa por el mismo medio de pago.'],
};
// Detalle del pedido para el correo: productos, totales, envío y pago.
// Devuelve { texto, html }: el texto va como lista "- …" (versión sin
// formato) y el HTML la reemplaza por tarjetas (ver htmlCorreo).
async function detallePedidoCorreo(pedidoId) {
    const pe = (await pool.query('SELECT * FROM pedidos WHERE id = $1', [pedidoId])).rows[0];
    const items = (await pool.query(
        `SELECT pi.cantidad, pi.subtotal, pi.garantia_plan, pi.garantia_meses, p.id AS producto_id, p.nombre
         FROM pedido_items pi LEFT JOIN productos p ON p.id = pi.producto_id WHERE pi.pedido_id = $1 ORDER BY pi.id`, [pedidoId])).rows;
    const pts = (await pool.query(`SELECT COALESCE(SUM(puntos),0)::int AS n FROM movimientos_puntos WHERE pedido_id = $1 AND tipo = 'ganado'`, [pedidoId])).rows[0].n;
    const imps = Array.isArray(pe.impuestos_detalle) && pe.impuestos_detalle.length ? pe.impuestos_detalle : [{ nombre: 'IVA', porcentaje: 16, monto: pe.impuestos }];
    const fecha = (d) => new Date(d).toLocaleString('es-MX', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Mexico_City' });
    const totales = [
        ['Productos', precioTxt(Number(pe.subtotal))],
        ...(Number(pe.descuento_promocion) > 0 ? [['Promociones', '-' + precioTxt(Number(pe.descuento_promocion))]] : []),
        ...imps.map((t) => [`${t.nombre} (${Number(t.porcentaje)}%)`, precioTxt(Number(t.monto))]),
        ['Envío', Number(pe.envio) === 0 ? 'Gratis' : precioTxt(Number(pe.envio))],
        ...(Number(pe.descuento) > 0 ? [['Puntos canjeados', '-' + precioTxt(Number(pe.descuento))]] : []),
        ...(Number(pe.descuento_cupon) > 0 ? [['Cupón', '-' + precioTxt(Number(pe.descuento_cupon))]] : []),
    ];
    const datos = [
        ['Pedido', `${pe.numero_orden} · ${fecha(pe.fecha_pedido)}`],
        ['Envío a', pe.direccion_envio || '—'],
        ['Pago', `${pe.metodo_pago || '—'}${pe.pago_estado === 'pendiente' ? ' (pendiente)' : ''}`],
        ...(pe.pago_estado === 'pendiente' && pe.pago_referencia ? [['Referencia de pago', `${pe.pago_referencia}${pe.pago_vence ? ' · vence ' + fecha(pe.pago_vence) : ''}`]] : []),
        ...(pe.numero_guia ? [['Guía de envío', `${pe.numero_guia}${pe.transportista ? ' (' + pe.transportista + ')' : ''}`]] : []),
        ...(pts ? [['Puntos ganados', `${pts.toLocaleString('es-MX')} puntos del Club`]] : []),
    ];
    const texto = items.map((i) => `- ${i.nombre || 'Producto'} × ${i.cantidad}: ${precioTxt(Number(i.subtotal))}${i.garantia_plan && i.garantia_meses ? ` (garantía ${i.garantia_plan}, ${i.garantia_meses} meses)` : ''}`)
        .concat(totales.map(([k, v]) => `- ${k}: ${v}`), [`- TOTAL: ${precioTxt(Number(pe.total))}`], datos.map(([k, v]) => `- ${k}: ${v}`)).join('\n');
    const fila = (k, v, estilo = '') => `<tr><td style="padding:5px 0;color:${KZ.suave};${estilo}">${escH(k)}</td><td align="right" style="padding:5px 0;font-family:${KZ.mono};color:${KZ.texto};${estilo}">${escH(v)}</td></tr>`;
    const html = `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 16px;background:${KZ.panel2};border:1px solid ${KZ.linea};border-radius:10px">
        <tr><td style="padding:14px 16px 6px;font-family:${KZ.titulo};font-style:italic;font-weight:900;text-transform:uppercase;font-size:13px;color:${KZ.acentoClaro}">Tu pedido</td></tr>
        ${items.map((i) => `<tr><td style="padding:8px 16px;border-top:1px solid ${KZ.linea}">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
              <td style="color:#ffffff;font-weight:bold">${escH(i.nombre || 'Producto')} <span style="color:${KZ.suave};font-weight:normal">× ${i.cantidad}</span>
                ${i.garantia_plan && i.garantia_meses ? `<div style="font-size:12px;color:${KZ.exito};font-weight:normal">Garantía ${escH(i.garantia_plan)} · ${i.garantia_meses} meses</div>` : ''}</td>
              <td align="right" style="font-family:${KZ.mono};color:${KZ.texto};white-space:nowrap">${precioTxt(Number(i.subtotal))}</td>
            </tr></table></td></tr>`).join('')}
        <tr><td style="padding:8px 16px;border-top:1px solid ${KZ.linea}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px">
            ${totales.map(([k, v]) => fila(k, v)).join('')}
            ${fila('Total', precioTxt(Number(pe.total)), `font-size:17px;font-weight:bold;color:#ffffff;padding-top:9px;border-top:1px solid ${KZ.linea}`)}
          </table></td></tr>
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;font-size:13px">
        ${datos.map(([k, v]) => `<tr><td style="padding:6px 0;color:${KZ.suave};white-space:nowrap;vertical-align:top;width:1%;padding-right:14px">${escH(k)}</td><td style="padding:6px 0;color:${KZ.texto}">${escH(v)}</td></tr>`).join('')}
      </table>`;
    return { texto, html };
}

async function avisarEstadoPedidos() {
    const r = await pool.query(
        `SELECT pe.id, pe.numero_orden, pe.estado, pe.estado_notificado, pe.total, pe.metodo_tipo, pe.pago_estado, pe.numero_guia, pe.transportista, pe.rastreo_url,
                c.id AS cliente_id, c.nombre, c.correo, c.token_baja,
                COALESCE((c.preferencias->>'estado_pedidos')::boolean, TRUE) AS quiere
         FROM pedidos pe JOIN clientes c ON c.id = pe.cliente_id
         WHERE pe.estado IS DISTINCT FROM pe.estado_notificado AND ${CLIENTE_AVISABLE}
         ORDER BY pe.id LIMIT 50`);
    for (const p of r.rows) {
        // PayPal pendiente: el cliente está pagando en ese momento; no se le
        // manda "esperando tu pago". Se avisa cuando se confirma (o si vence).
        if (p.metodo_tipo === 'paypal' && p.estado === 'pendiente') continue;
        await pool.query('UPDATE pedidos SET estado_notificado = $2 WHERE id = $1', [p.id, p.estado]);
        const t = TEXTO_ESTADO_PEDIDO[p.estado];
        if (!p.quiere || !t) continue;
        // Al crearse confirmado (pago con tarjeta) se dice "Recibimos tu pedido"
        const titulo = p.estado_notificado == null && p.estado === 'confirmado' ? 'Recibimos tu pago y tu pedido' : t[0];
        let extra = t[1];
        if (p.estado === 'cancelado') {
            extra = p.pago_estado === 'pendiente' ? 'Como no se había pagado, no hay ningún cargo.'
                : p.metodo_tipo === 'monedero' ? 'El importe regresó a tu monedero Kozmok.'
                : p.metodo_tipo === 'paypal' ? 'Te devolvimos el pago por PayPal; si pagaste con tarjeta, tu banco puede tardar de 5 a 10 días hábiles en reflejarlo.'
                : 'El reembolso se hace por el mismo medio con el que pagaste; puede tardar de 5 a 10 días hábiles según tu banco.';
            extra += ' Los puntos que ganaste con este pedido se descontaron y los que canjeaste se te devolvieron.';
        }
        // Enviado: la guía va arriba, con el botón para rastrear el paquete.
        const ras = p.estado === 'enviado' ? Paqueterias.rastreo(p.transportista, p.numero_guia, p.rastreo_url) : null;
        if (ras) extra += `\n\nPaquetería: ${ras.nombre}\nNúmero de guía: ${ras.guia}\n${textoRastreo(ras)}`;
        const det = await detallePedidoCorreo(p.id);
        await enviarCorreo(pool, {
            para: p.correo, tipo: 'pedido', cliente_id: p.cliente_id, pedido_id: p.id, notificar: false,   // el trigger ya avisó en la cuenta
            asunto: `${titulo} · ${p.numero_orden}`,
            cuerpo: `Hola ${p.nombre.split(' ')[0]}:\n\n${titulo}: ${p.numero_orden} por ${precioTxt(p.total)}.\n${extra}\n\n${det.texto}\n\n¿Algo no cuadra? Responde este correo o escríbenos desde Soporte en tu cuenta.`,
            extraHtml: det.html,
            boton: ras ? botonRastreo(ras, p.id)
                : { texto: p.estado === 'pendiente' ? 'Ver mi ficha de pago' : 'Ver mi pedido', url: p.estado === 'pendiente' ? `${urlBase(null)}/recibo.html?id=${p.id}` : `${urlBase(null)}/pedidos.html` },
            bajaUrl: bajaUrlDe(null, p.token_baja, 'estado_pedidos'),
        });
    }
}

let avisando = false;   // una sola revisión a la vez (evita correos repetidos)
async function enviarAvisos() {
    if (!correo.configurado() || avisando) return;
    avisando = true;
    try {
        await avisarPromocionesNuevas().catch((e) => console.error('Boletín:', e.message));
        await avisarFavoritos().catch((e) => console.error('Avisos de favoritos:', e.message));
        await avisarEstadoPedidos().catch((e) => console.error('Avisos de pedidos:', e.message));
    } finally { avisando = false; }
}
// Revisa en unos segundos (tras crear una promoción, un pedido, etc.)
const avisarPronto = () => setTimeout(() => enviarAvisos().catch(() => {}), 3000);

let revisandoEnvios = false;
async function revisarEnvios() {
    if (revisandoEnvios) return;
    revisandoEnvios = true;
    try {
        await reintentarCancelaciones().catch((e) => console.error('Cancelar guías:', e.message));
        await rastrearEnvios().catch((e) => console.error('Rastreo de envíos:', e.message));
    } finally { revisandoEnvios = false; }
}
async function tareasPeriodicas() {
    await pool.query("DELETE FROM qr_login WHERE creado < CURRENT_TIMESTAMP - INTERVAL '1 day'").catch(() => null);
    await pool.query("DELETE FROM notificaciones_cliente WHERE fecha < CURRENT_TIMESTAMP - INTERVAL '90 days'").catch(() => null);
    await pool.query("DELETE FROM registros_pendientes WHERE expira < CURRENT_TIMESTAMP - INTERVAL '1 day'").catch(() => null);
    // Recargas con PayPal que se iniciaron y no se pagaron en 3 horas
    await pool.query(`UPDATE pagos_paypal SET estado = 'vencida' WHERE tipo = 'recarga' AND estado = 'creada' AND fecha < CURRENT_TIMESTAMP - INTERVAL '3 hours'`)
        .catch((e) => console.error('PayPal vencidas:', e.message));
    await procesarReabastoAutomatico().catch((e) => console.error('Reabasto:', e.message));
    await conciliarPayPalPendientes().catch((e) => console.error('PayPal en revisión:', e.message));
    await cancelarPagosVencidos().catch((e) => console.error('Pagos vencidos:', e.message));
    revisarEnvios();   // sin esperar: si la paquetería tarda, no detiene lo demás
    await enviarAvisos();
    await notif.revisar().catch((e) => console.error('Notificaciones del panel:', e.message));
    await cupones.revisarBienvenidas().catch((e) => console.error('Cupones de bienvenida:', e.message));
    // Transferencias al monedero que nadie confirmó en 3 días: se cancelan
    await pool.query(`UPDATE movimientos_monedero SET estado = 'cancelado'
                      WHERE tipo = 'recarga' AND estado = 'pendiente' AND fecha < CURRENT_TIMESTAMP - ($1 || ' days')::interval`, [String(MON.pendienteDias)])
        .catch((e) => console.error('Recargas vencidas:', e.message));
}

function generarReferenciaPago(tipo) {
    const n = String(Math.floor(Math.random() * 1e10)).padStart(10, '0');
    return (tipo === 'spei' ? 'SPEI-' : 'TIENDA-') + n;
}

// =========================================================
// GARANTÍAS EXTENDIDAS
//   El costo es un % del precio del producto. Debe estar en
//   sincronía con public/js/garantia.js (solo para mostrar).
// =========================================================
// Todo producto entregado ya trae la GARANTÍA KOZMOK de 12 meses sin costo
// (GARANTIA_BASE). Los planes extendidos amplían la cobertura total a 24 o
// 36 meses. 'b12' ya no se ofrece (igualaba a la incluida); se conserva
// para los pedidos viejos que la compraron.
const GARANTIA_BASE = { plan: 'Garantía Kozmok · 12 meses', meses: Math.max(1, Number(process.env.GARANTIA_BASE_MESES) || 12) };
const PLANES_GARANTIA = [
    { clave: 'none', label: `Garantía Kozmok · ${GARANTIA_BASE.meses} meses (incluida)`, meses: 0, factor: 0 },
    { clave: 'b12',  label: 'Básica · 12 meses',      meses: 12, factor: 0.06, ofrecer: false },
    { clave: 'e24',  label: 'Extendida · 24 meses',   meses: 24, factor: 0.12 },
    { clave: 't36',  label: 'Total · 36 meses',       meses: 36, factor: 0.18 },
];
function planGarantia(clave) {
    return PLANES_GARANTIA.find((p) => p.clave === clave) || PLANES_GARANTIA[0];
}
function costoGarantia(precio, clave) {
    return Math.round(Number(precio || 0) * planGarantia(clave).factor);
}
function planesParaProducto(precio) {
    return PLANES_GARANTIA.filter((p) => p.ofrecer !== false).map((p) => ({ ...p, costo: Math.round(Number(precio || 0) * p.factor) }));
}
// Garantía Kozmok incluida: se emite al entregar el pedido para cada partida
// que no compró una extendida (y que no tenga ya garantía). Corre desde la
// entrega del producto.
async function emitirGarantiasBase(db, pedidoId) {
    const items = await db.query(
        `SELECT pi.id, pi.producto_id, pe.cliente_id FROM pedido_items pi JOIN pedidos pe ON pe.id = pi.pedido_id
         WHERE pi.pedido_id = $1 AND pe.cliente_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM garantias g WHERE g.pedido_item_id = pi.id)`, [pedidoId]);
    for (const it of items.rows) {
        const g = await db.query(
            `INSERT INTO garantias (folio, codigo, pedido_id, pedido_item_id, cliente_id, producto_id, plan, meses, costo, inicio, vence)
             VALUES ('GAR-TMP', $1, $2, $3, $4, $5, $6, $7::int, 0, CURRENT_DATE, (CURRENT_DATE + make_interval(months => $7::int))::date) RETURNING id`,
            [codigoGarantia(), pedidoId, it.id, it.cliente_id, it.producto_id, GARANTIA_BASE.plan, GARANTIA_BASE.meses]);
        await db.query(`UPDATE garantias SET folio = 'GAR-' || (100000 + id) WHERE id = $1`, [g.rows[0].id]);
    }
    return items.rows.length;
}
function codigoGarantia() {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 16; i++) { if (i && i % 4 === 0) s += '-'; s += abc[Math.floor(Math.random() * abc.length)]; }
    return s; // p.ej. AB3C-9KTP-2MQ7-XY4Z
}

// =========================================================
// MONEDERO ELECTRÓNICO (Etapa 4) — helpers
// =========================================================
// Monedero del cliente (lo crea si no existe). Con `bloquear` toma la fila
// FOR UPDATE para que dos cargos a la vez no dejen el saldo negativo.
async function monederoDe(db, clienteId, { bloquear = false } = {}) {
    await db.query('INSERT INTO monederos (cliente_id) VALUES ($1) ON CONFLICT (cliente_id) DO NOTHING', [clienteId]);
    const r = await db.query(`SELECT * FROM monederos WHERE cliente_id = $1 ${bloquear ? 'FOR UPDATE' : ''}`, [clienteId]);
    return { ...r.rows[0], saldo: Number(r.rows[0].saldo) };
}

// Aplica un cargo (-) o abono (+) al monedero y deja el movimiento con el
// saldo resultante. Lanza error si el saldo no alcanza.
async function moverMonedero(db, monedero, { tipo, monto, concepto, metodo = null, referencia = null, pedidoId = null, usuarioId = null }) {
    monto = redondear(monto);
    if (!monto) throw new Error('El monto no puede ser cero');
    const nuevo = redondear(Number(monedero.saldo) + monto);
    if (nuevo < 0) throw new Error(`Saldo insuficiente en el monedero (disponible: ${formatoMXN(monedero.saldo)})`);
    await db.query('UPDATE monederos SET saldo = $1 WHERE id = $2', [nuevo, monedero.id]);
    const mov = await db.query(
        `INSERT INTO movimientos_monedero (monedero_id, tipo, monto, saldo_resultante, concepto, metodo, referencia, estado, pedido_id, usuario_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'aplicado',$8,$9) RETURNING *`,
        [monedero.id, tipo, monto, nuevo, String(concepto || '').slice(0, 200), metodo, referencia, pedidoId, usuarioId]);
    monedero.saldo = nuevo;
    return mov.rows[0];
}

function formatoMXN(n) {
    return Number(n || 0).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
}

// Métodos de pago de la tienda en línea. inmediato = se cobra al confirmar.
// PayPal (cuenta o tarjeta) se cobra de verdad en PayPal: el pedido nace
// pendiente y se confirma cuando el servidor captura el pago (ver
// /api/pagos/paypal/*). Si el cliente no paga en 60 minutos se cancela solo.
// Ya no existe la "tarjeta" que se daba por cobrada sin pasar por un banco.
// Datos de la empresa y de la cuenta para recibir transferencias (SPEI).
// Vienen del .env: no se inventan. Sin una CLABE válida (18 dígitos con su
// dígito verificador) la transferencia no se ofrece en la tienda, para que
// nadie mande dinero a una cuenta que no existe.
function clabeValida(c) {
    if (!/^\d{18}$/.test(c)) return false;
    const pesos = [3, 7, 1];
    const suma = [...c.slice(0, 17)].reduce((a, d, i) => a + (Number(d) * pesos[i % 3]) % 10, 0);
    return (10 - (suma % 10)) % 10 === Number(c[17]);
}
const EMPRESA = (() => {
    const t = (k) => (process.env[k] || '').trim();
    const nombre = t('EMPRESA_NOMBRE') || 'Kozmok';
    const clabe = t('SPEI_CLABE').replace(/\s+/g, '');
    if (clabe && !clabeValida(clabe)) console.warn('SPEI_CLABE no es una CLABE válida (18 dígitos con dígito verificador): la transferencia queda desactivada');
    return {
        nombre, rfc: t('EMPRESA_RFC').toUpperCase() || null, domicilio: t('EMPRESA_DOMICILIO') || null,
        banco: t('SPEI_BANCO') || null, clabe: clabeValida(clabe) ? clabe : null, beneficiario: t('SPEI_BENEFICIARIO') || nombre,
    };
})();
const speiConfigurado = () => !!(EMPRESA.clabe && EMPRESA.banco);
const datosTransferencia = (referencia) => ({ banco: EMPRESA.banco, clabe: EMPRESA.clabe, beneficiario: EMPRESA.beneficiario, referencia });

const METODOS_TIENDA = {
    paypal:   { inmediato: false, minutos: Number(process.env.PAYPAL_MINUTOS_PARA_PAGAR) || 60 },
    monedero: { inmediato: true },
    spei:     { inmediato: false, dias: 3 },
    tienda:   { inmediato: false, dias: 5 },
};

// 4.1.2 Procesos de pago: validar stock -> generar pedido -> registrar
// pago -> actualizar inventario -> guardar estado. Todo en una transacción.
// También responde en POST /api/pagos/procesar (nombre del documento).
const MAX_PIEZAS_POR_PRODUCTO = Number(process.env.MAX_PIEZAS_POR_PRODUCTO) || 10;
const MAX_PEDIDOS_SIN_PAGAR = Number(process.env.MAX_PEDIDOS_SIN_PAGAR) || 3;
const procesarCompra = asyncRoute(async (req, res) => {
    const cliente_id = req.cliente.id;
    const verif = await pool.query('SELECT correo_verificado FROM clientes WHERE id = $1', [cliente_id]);
    if (verif.rows[0] && verif.rows[0].correo_verificado === false) {
        return res.status(403).json({ message: 'Confirma tu correo para poder comprar: escribe el código que te enviamos.', codigo: 'correo_no_verificado' });
    }
    const { items, direccion_envio, notas } = req.body;
    let metodo_pago = req.body.metodo_pago;
    const metodo_tipo = req.body.metodo_tipo === 'tarjeta' ? 'paypal' : req.body.metodo_tipo;   // la tarjeta se cobra por PayPal
    const metodo = METODOS_TIENDA[metodo_tipo];
    if (!metodo) return res.status(400).json({ message: 'Elige cómo quieres pagar' });
    if (metodo_tipo === 'paypal' && !paypal.configurado()) {
        return res.status(503).json({ message: 'El pago con PayPal o tarjeta no está disponible por ahora. Elige transferencia, pago en tienda o monedero.' });
    }
    if (metodo_tipo === 'spei' && !speiConfigurado()) {
        return res.status(503).json({ message: 'El pago por transferencia no está disponible por ahora. Elige otra forma de pago.' });
    }
    let puntos_canjear = Math.max(0, Math.floor(Number(req.body.puntos_canjear) || 0));
    if (!items || items.length === 0) {
        return res.status(400).json({ message: 'El carrito no tiene productos' });
    }
    if (metodo_tipo === 'paypal') metodo_pago = 'PayPal o tarjeta (PayPal)';
    if (metodo_tipo === 'monedero') metodo_pago = 'Monedero Kozmok';
    // Antifraude de clientes:
    //  - Piezas por producto: evita acaparar existencias (sobre todo en promoción) para revender.
    const porProducto = {};
    for (const it of items) porProducto[it.producto_id] = (porProducto[it.producto_id] || 0) + Math.floor(Number(it.cantidad) || 0);
    if (Object.values(porProducto).some((n) => n > MAX_PIEZAS_POR_PRODUCTO)) {
        return res.status(400).json({ message: `Puedes llevar hasta ${MAX_PIEZAS_POR_PRODUCTO} piezas de cada producto por pedido. Para compras por volumen escríbenos desde Soporte.` });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Una compra a la vez por cliente: si llegan dos envíos juntos (doble clic,
        // regresar y volver a confirmar, dos pestañas), el segundo espera aquí a que
        // termine el primero y luego ve el carrito ya vacío.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('kz-compra'), $1)`, [cliente_id]);
        const enCarrito = await client.query(
            `SELECT COUNT(*)::int AS n FROM carrito_detalle cd JOIN carrito ca ON ca.id = cd.carrito_id WHERE ca.cliente_id = $1`, [cliente_id]);
        if (enCarrito.rows[0].n === 0) {
            await client.query('ROLLBACK');
            const ult = await pool.query(
                `SELECT id, numero_orden, metodo_tipo FROM pedidos WHERE cliente_id = $1 AND fecha_pedido > NOW() - INTERVAL '10 minutes'
                  ORDER BY id DESC LIMIT 1`, [cliente_id]);
            const p = ult.rows[0];
            return res.status(409).json(p
                ? { message: `Tu pedido ${p.numero_orden} ya está creado.`, codigo: 'pedido_ya_creado', pedido_id: p.id, metodo_tipo: p.metodo_tipo }
                : { message: 'Tu carrito está vacío. Si ya hiciste tu pedido, lo ves en Mis pedidos.', codigo: 'carrito_vacio' });
        }
        //  - Pedidos sin pagar (PayPal / SPEI / tienda): apartan stock; se limita cuántos puede
        //    tener abiertos. Se cuenta dentro del candado para que dos envíos juntos no lo brinquen.
        if (!metodo.inmediato) {
            const abiertos = await client.query(`SELECT COUNT(*)::int AS n FROM pedidos WHERE cliente_id = $1 AND estado = 'pendiente' AND pago_estado = 'pendiente'`, [cliente_id]);
            if (abiertos.rows[0].n >= MAX_PEDIDOS_SIN_PAGAR) {
                await client.query('ROLLBACK');
                return res.status(400).json({ message: `Ya tienes ${abiertos.rows[0].n} pedidos esperando pago. Págalos o cancélalos antes de hacer otro.` });
            }
        }
        // Milisegundos + 3 dígitos al azar: dos clientes que compran en el mismo
        // milisegundo ya no chocan con el UNIQUE de numero_orden.
        const numero_orden = 'ORD-' + Date.now() + String(crypto.randomInt(1000)).padStart(3, '0');

        // 1) Validar stock (con bloqueo de fila) y armar las líneas.
        const lineas = [];
        for (const item of items) {
            const cantidad = Math.floor(Number(item.cantidad));
            if (!(cantidad > 0)) throw new Error('Cantidad inválida en el carrito');
            const prod = await client.query('SELECT id, precio, stock, nombre, categoria_id, activo FROM productos WHERE id = $1 FOR UPDATE', [item.producto_id]);
            if (prod.rows.length === 0) throw new Error('Uno de los productos de tu carrito ya no existe; quítalo para continuar');
            if (!prod.rows[0].activo) throw new Error(`"${prod.rows[0].nombre}" ya no está a la venta; quítalo de tu carrito para continuar`);
            const p = prod.rows[0];
            // Se compara contra el total pedido de ese producto (si viene en
            // varias líneas, cada una por separado pasaría la revisión).
            if (p.stock < porProducto[item.producto_id]) throw new Error(`Stock insuficiente para "${p.nombre}" (disponible: ${p.stock})`);
            const gp = planGarantia(item.garantia);
            lineas.push({
                producto_id: p.id, categoria_id: p.categoria_id, nombre: p.nombre, precio: Number(p.precio), cantidad,
                garantia_plan: gp.meses ? gp.label : null, garantia_meses: gp.meses, garantia_costo: costoGarantia(p.precio, gp.clave) * cantidad,
            });
        }

        // 2) Totales: promociones vigentes + impuestos configurados + envío + puntos.
        const [promos, imps] = await Promise.all([promocionesVigentes(client), impuestosActivos(client)]);
        // Cupón (se bloquea la fila: dos compras juntas no lo usan dos veces)
        let cupon = null;
        if (req.body.cupon) {
            const rc = await cupones.paraUsar(client, cliente_id, req.body.cupon, { bloquear: true });
            if (rc.error) throw new Error(rc.error);
            cupon = rc.cupon;
        }
        // Envío: una de las opciones que se le cotizaron (precio del servidor).
        const opcionEnvio = opcionEnvioGuardada(req.body.envio, cliente_id, lineas);
        if (!opcionEnvio && envia.configurado()) {
            throw Object.assign(new Error('Vuelve a elegir cómo quieres recibir tu pedido (las opciones de envío se actualizaron).'), { codigo: 'envio_vencido' });
        }
        if (opcionEnvio && !String(direccion_envio || '').includes(opcionEnvio.cp)) {
            throw Object.assign(new Error('La dirección cambió: vuelve a elegir la paquetería para ese código postal.'), { codigo: 'envio_vencido' });
        }
        exigirDestinoCompleto(opcionEnvio, req.body.envio_contacto);
        let cot = cotizarLineas(lineas, promos, imps, { cupon, opcionEnvio });
        if (cupon && cot.cupon && cot.cupon.error) throw new Error(cot.cupon.error);
        let descuento = 0;
        if (puntos_canjear > 0) {
            const cli = await client.query('SELECT puntos FROM clientes WHERE id = $1 FOR UPDATE', [cliente_id]);
            const saldo = Math.max(0, Number(cli.rows[0].puntos) || 0);   // un saldo negativo no se canjea
            puntos_canjear = Math.min(puntos_canjear, saldo);
            puntos_canjear = puntos_canjear - (puntos_canjear % 100);                    // solo múltiplos de 100
            descuento = Math.min(puntos_canjear * VALOR_PUNTO, cot.base_impuestos);      // nunca deja la base en negativo
            puntos_canjear = Math.round(descuento / VALOR_PUNTO);
            cot = cotizarLineas(lineas, promos, imps, { descuentoPuntos: descuento, cupon, opcionEnvio });
        }
        const { subtotal, envio, total } = cot;

        // 3) Pago: el monedero se cobra al instante. PayPal queda pendiente
        //    hasta que PayPal confirma el cobro; SPEI / pago en tienda quedan
        //    pendientes con referencia y plazo.
        const inmediato = metodo.inmediato;
        const pago_estado = inmediato ? 'pagado' : 'pendiente';
        const estado = inmediato ? 'confirmado' : 'pendiente';
        const pago_referencia = inmediato || metodo_tipo === 'paypal' ? null : generarReferenciaPago(metodo_tipo);
        const pago_vence = inmediato ? null : new Date(Date.now() + (metodo.minutos ? metodo.minutos * 60000 : metodo.dias * 86400000));
        let monedero = null;
        if (metodo_tipo === 'monedero') {
            monedero = await monederoDe(client, cliente_id, { bloquear: true });
            if (monedero.estado !== 'activo') throw new Error(MENSAJE_ESTADO_MONEDERO[monedero.estado] || 'Tu monedero no está disponible. Contacta a soporte.');
            if (monedero.saldo < total) throw new Error(`Saldo insuficiente en el monedero: tienes ${formatoMXN(monedero.saldo)} y el total es ${formatoMXN(total)}`);
        }

        const pedido = await client.query(
            `INSERT INTO pedidos (numero_orden, cliente_id, subtotal, impuestos, impuestos_detalle, envio, descuento, descuento_promocion, total, estado,
                                  metodo_pago, metodo_tipo, pago_estado, pago_referencia, pago_vence, direccion_envio, notas, fecha_confirmacion)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
            [numero_orden, cliente_id, subtotal, cot.impuestos_total, JSON.stringify(cot.impuestos), envio, descuento, cot.descuento_promocion, total, estado,
                metodo_pago || metodo_tipo, metodo_tipo, pago_estado, pago_referencia, pago_vence, direccion_envio, notas,
                inmediato ? new Date() : null]
        );
        const pedidoId = pedido.rows[0].id;
        if (opcionEnvio) {
            const u = await client.query(
                `UPDATE pedidos SET envio_carrier = $2, envio_servicio = $3, envio_servicio_nombre = $4, envio_entrega = $5, envio_sucursal = $6,
                        envio_costo_paqueteria = $7, envio_destino = $8 WHERE id = $1
                 RETURNING envio_carrier, envio_servicio, envio_servicio_nombre, envio_entrega, envio_sucursal`,
                [pedidoId, opcionEnvio.carrier, opcionEnvio.servicio, opcionEnvio.carrier ? `${opcionEnvio.paqueteria} · ${opcionEnvio.descripcion}` : opcionEnvio.paqueteria,
                    opcionEnvio.entrega || null, !!opcionEnvio.sucursal, opcionEnvio.carrier ? opcionEnvio.precio : null, JSON.stringify(destinoParaGuia(opcionEnvio.destino, req.body.envio_contacto))]);
            Object.assign(pedido.rows[0], u.rows[0]);
        }
        if (cupon && cot.descuento_cupon > 0) {
            await client.query('UPDATE pedidos SET cupon_id = $2, descuento_cupon = $3 WHERE id = $1', [pedidoId, cupon.id, cot.descuento_cupon]);
            await cupones.marcarUsado(client, cupon.id, pedidoId);
            Object.assign(pedido.rows[0], { cupon_id: cupon.id, descuento_cupon: cot.descuento_cupon });
        }

        // 4) Partidas, inventario (salida + movimiento + reabasto) y garantías.
        for (const d of cot.lineas) {
            const it = await client.query(
                `INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, garantia_plan, garantia_meses, garantia_costo, promocion_id, descuento)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
                [pedidoId, d.producto_id, d.cantidad, d.precio, redondear(d.precio * d.cantidad), d.garantia_plan, d.garantia_meses, d.garantia_costo, d.promocion_id, d.descuento]
            );
            await client.query('UPDATE productos SET stock = stock - $1 WHERE id = $2', [d.cantidad, d.producto_id]);
            await client.query(
                `INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, motivo) VALUES ($1,'salida',$2,$3)`,
                [d.producto_id, d.cantidad, `Venta en línea ${numero_orden}`]
            );
            await generarOrdenAutomaticaSiCritico(client, d.producto_id, 'demanda');
            if (d.garantia_meses > 0) {
                const vence = new Date();
                vence.setMonth(vence.getMonth() + d.garantia_meses);
                const g = await client.query(
                    `INSERT INTO garantias (folio, codigo, pedido_id, pedido_item_id, cliente_id, producto_id, plan, meses, costo, inicio, vence)
                     VALUES ('GAR-TMP', $1, $2, $3, $4, $5, $6, $7, $8, CURRENT_DATE, $9)
                     RETURNING id`,
                    [codigoGarantia(), pedidoId, it.rows[0].id, cliente_id, d.producto_id, d.garantia_plan, d.garantia_meses, d.garantia_costo, vence.toISOString().slice(0, 10)]
                );
                await client.query(`UPDATE garantias SET folio = 'GAR-' || (100000 + id) WHERE id = $1`, [g.rows[0].id]);
            }
        }

        // 5) Cargo al monedero (si se pagó con él).
        let monedero_saldo = null;
        if (monedero) {
            await moverMonedero(client, monedero, { tipo: 'compra', monto: -total, concepto: `Compra ${numero_orden}`, pedidoId });
            monedero_saldo = monedero.saldo;
        }

        // El canje de puntos siempre se retiene al crear el pedido (si se
        // cancela, se devuelve). Los puntos GANADOS y las métricas solo se
        // aplican cuando el pago está confirmado.
        if (puntos_canjear > 0) {
            await client.query('UPDATE clientes SET puntos = puntos - $1 WHERE id = $2', [puntos_canjear, cliente_id]);
            await client.query(
                `INSERT INTO movimientos_puntos (cliente_id, tipo, puntos, motivo, pedido_id) VALUES ($1,'canjeado',$2,$3,$4)`,
                [cliente_id, -puntos_canjear, `Descuento en ${numero_orden}`, pedidoId]
            );
        }

        let puntos_ganados = 0;
        if (inmediato) {
            puntos_ganados = await aplicarCobroPedido(client, pedido.rows[0]);
        }

        await vaciarCarrito(client, cliente_id);
        await client.query(`UPDATE carrito SET estado = 'convertido' WHERE cliente_id = $1`, [cliente_id]);
        const pago = await client.query('SELECT * FROM pagos WHERE pedido_id = $1', [pedidoId]);
        await client.query('COMMIT');

        res.status(201).json({
            ...pedido.rows[0], puntos_ganados, puntos_canjeados: puntos_canjear,
            metodo_tipo, garantias_total: cot.garantias, promociones: cot.promociones, cupon: cot.cupon,
            pago: pago.rows[0] || null, monedero_saldo,
        });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ message: seg.mensajeSeguro(error), ...(error.codigo ? { codigo: error.codigo } : {}) });
    } finally {
        client.release();
    }
});
app.post('/api/pedidos', limiteDinero, requireCliente, (req, res, next) => { res.on('finish', avisarPronto); next(); }, procesarCompra);
app.post('/api/pagos/procesar', limiteDinero, requireCliente, procesarCompra);

// =========================================================
// FACTURA ELECTRÓNICA (CFDI 4.0) con Facturama — sandbox: sin validez fiscal
//   GET  /api/facturacion/config
//   GET/PUT /api/clientes/:id/datos-fiscales
//   POST /api/pedidos/:id/factura            (cliente, pedido pagado y suyo)
//   GET  /api/facturas/:id/(pdf|xml)          (cliente dueño o equipo)
//   GET  /api/admin/facturas · POST /api/admin/facturas {numero_orden, datos fiscales}
//   POST /api/admin/facturas/:id/cancelar
// Los montos salen del pedido guardado (no del navegador) y la factura queda
// sellada: no se edita ni se borra, solo se cancela ante el SAT.
// =========================================================
const FISCAL = {
    regimenes: {
        601: 'General de Ley Personas Morales', 603: 'Personas Morales con Fines no Lucrativos',
        605: 'Sueldos y Salarios e Ingresos Asimilados a Salarios', 606: 'Arrendamiento', 608: 'Demás ingresos',
        612: 'Personas Físicas con Actividades Empresariales y Profesionales', 616: 'Sin obligaciones fiscales',
        620: 'Sociedades Cooperativas de Producción', 621: 'Incorporación Fiscal', 625: 'Actividades Empresariales con ingresos a través de Plataformas Tecnológicas',
        626: 'Régimen Simplificado de Confianza',
    },
    usos: { G01: 'Adquisición de mercancías', G03: 'Gastos en general', I04: 'Equipo de cómputo y accesorios', S01: 'Sin efectos fiscales' },
    // Forma de pago del SAT (c_FormaPago) según cómo se pagó el pedido
    formaPago: { paypal: '31', spei: '03', tienda: '01', monedero: '05', efectivo: '01', tarjeta: '04', transferencia: '03' },
    diasParaFacturar: Number(process.env.FACTURA_DIAS_LIMITE) || 30,
    // Receptores de prueba publicados por el SAT: en el sandbox del PAC solo se
    // aceptan RFC de esta lista, con su nombre, código postal y régimen exactos.
    // Se ofrecen en el formulario de factura únicamente en modo sandbox.
    ejemplosSandbox: [
        { rfc: 'URE180429TM6', razon_social: 'UNIVERSIDAD ROBOTICA ESPAÑOLA', codigo_postal: '86991', regimen_fiscal: '603', uso_cfdi: 'G03' },
        { rfc: 'JES900109Q90', razon_social: 'JIMENEZ ESTRADA SALAS', codigo_postal: '37161', regimen_fiscal: '601', uso_cfdi: 'G01' },
        { rfc: 'IVD920810GU2', razon_social: 'INNOVACION VALOR Y DESARROLLO', codigo_postal: '63901', regimen_fiscal: '601', uso_cfdi: 'G03' },
        { rfc: 'XOJI740919U48', razon_social: 'INGRID XODAR JIMENEZ', codigo_postal: '76028', regimen_fiscal: '612', uso_cfdi: 'G03' },
        { rfc: 'KAHO641101B39', razon_social: 'OSCAR KALA HAAK', codigo_postal: '76074', regimen_fiscal: '612', uso_cfdi: 'G01' },
        { rfc: 'MISC491214B86', razon_social: 'CECILIA MIRANDA SANCHEZ', codigo_postal: '01010', regimen_fiscal: '612', uso_cfdi: 'G03' },
    ],
};
const RFC_RE = /^([A-ZÑ&]{3,4})(\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])([A-Z\d]{2})([A\d])$/;

function validarFiscales(b) {
    const d = {
        rfc: String(b.rfc || '').trim().toUpperCase().replace(/[\s-]/g, ''),
        razon_social: String(b.razon_social || '').trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 254),
        regimen_fiscal: String(b.regimen_fiscal || '').trim(),
        codigo_postal: String(b.codigo_postal || '').trim(),
        uso_cfdi: String(b.uso_cfdi || 'G03').trim().toUpperCase(),
    };
    if (!RFC_RE.test(d.rfc)) return { error: 'El RFC no tiene un formato válido (12 caracteres para empresas, 13 para personas)' };
    if (d.rfc === 'XAXX010101000' || d.rfc === 'XEXX010101000') return { error: 'Ese RFC es el genérico de público en general; escribe el tuyo' };
    if (d.razon_social.length < 3) return { error: 'Escribe tu nombre o razón social tal como aparece en tu constancia de situación fiscal' };
    if (/\b(S\.?\s?A\.?(\s?DE\s?C\.?\s?V\.?)?|S\.?\s?DE\s?R\.?\s?L\.?)$/.test(d.razon_social)) return { error: 'Escribe la razón social sin el régimen societario (sin "S.A. de C.V."), como pide el CFDI 4.0' };
    if (!FISCAL.regimenes[d.regimen_fiscal]) return { error: 'Elige tu régimen fiscal' };
    if (!/^\d{5}$/.test(d.codigo_postal)) return { error: 'El código postal fiscal debe tener 5 dígitos' };
    if (!FISCAL.usos[d.uso_cfdi]) return { error: 'Elige el uso del CFDI' };
    const moral = d.rfc.length === 12;
    if (moral && ['605', '606', '608', '612', '616', '621', '625'].includes(d.regimen_fiscal)) return { error: 'Ese régimen es para personas físicas, pero el RFC es de empresa' };
    if (!moral && ['601', '603', '620'].includes(d.regimen_fiscal)) return { error: 'Ese régimen es para empresas, pero el RFC es de persona física' };
    return { datos: d };
}

// Clave de producto del SAT: la del producto o una por categoría
function claveSat(p) {
    if (p.clave_sat && /^\d{8}$/.test(p.clave_sat)) return p.clave_sat;
    const t = `${p.categoria || ''} ${p.nombre || ''}`.toLowerCase();
    if (/laptop|port[aá]til|notebook/.test(t)) return '43211503';
    if (/escritorio|desktop|\bpc\b|workstation|all.?in.?one/.test(t)) return '43211507';
    if (/teclado/.test(t)) return '43211706';
    if (/mouse|rat[oó]n/.test(t)) return '43211708';
    return '01010101';   // "No existe en el catálogo" (válido para el SAT)
}

const r2 = (n) => Math.round(Number(n) * 100) / 100;

// Arma el JSON del CFDI 4.0 a partir del pedido guardado.
async function armarCFDI(db, pedido, fiscales) {
    const items = (await db.query(
        `SELECT pi.*, p.nombre, p.clave_sat, c.nombre AS categoria FROM pedido_items pi
         LEFT JOIN productos p ON p.id = pi.producto_id LEFT JOIN categorias c ON c.id = p.categoria_id
         WHERE pi.pedido_id = $1 ORDER BY pi.id`, [pedido.id])).rows;
    const imps = Array.isArray(pedido.impuestos_detalle) ? pedido.impuestos_detalle : [];
    const iva = imps.find((t) => /iva/i.test(t.nombre || ''));
    const tasa = iva ? Number(iva.porcentaje) / 100 : (Number(pedido.impuestos) > 0 ? 0.16 : 0);

    // Conceptos antes de impuestos: productos (con su descuento de promoción) y garantías
    const conceptos = [];
    for (const it of items) {
        conceptos.push({ clave: claveSat(it), id: `P${it.producto_id || ''}`, desc: it.nombre || 'Producto', unidad: 'Pieza', claveUnidad: 'H87',
            precio: Number(it.precio_unitario), cantidad: Number(it.cantidad), descuento: Number(it.descuento || 0) });
        if (Number(it.garantia_costo) > 0) {
            conceptos.push({ clave: '81111812', id: `G${it.producto_id || ''}`, desc: `Garantía extendida ${it.garantia_meses} meses — ${it.nombre || ''}`.slice(0, 1000),
                unidad: 'Servicio', claveUnidad: 'E48', precio: Number(it.garantia_costo), cantidad: 1, descuento: 0 });
        }
    }
    // Los puntos y el cupón se descontaron del total (con IVA): se reparten como descuento antes de impuestos
    const descTotal = Number(pedido.descuento || 0) + Number(pedido.descuento_cupon || 0);
    let puntosBase = r2(descTotal / (1 + tasa));
    const bases = conceptos.map((c) => r2(c.precio * c.cantidad - c.descuento));
    const sumaBases = bases.reduce((a, b) => a + b, 0);
    conceptos.forEach((c, i) => {
        if (puntosBase <= 0 || sumaBases <= 0) return;
        const parte = i === conceptos.length - 1 ? puntosBase : Math.min(puntosBase, r2(descTotal / (1 + tasa) * bases[i] / sumaBases));
        const cabe = Math.min(parte, bases[i]);
        c.descuento = r2(c.descuento + cabe);
        puntosBase = r2(puntosBase - cabe);
    });
    // Envío: lo cobrado ya incluye IVA
    if (Number(pedido.envio) > 0) {
        conceptos.push({ clave: '78102203', id: 'ENVIO', desc: 'Envío a domicilio', unidad: 'Servicio', claveUnidad: 'E48',
            precio: r2(Number(pedido.envio) / (1 + tasa)), cantidad: 1, descuento: 0 });
    }

    const Items = conceptos.map((c) => {
        const subtotal = r2(c.precio * c.cantidad);
        const base = r2(subtotal - c.descuento);
        const imp = r2(base * tasa);
        return {
            ProductCode: c.clave, IdentificationNumber: c.id, Description: c.desc, Unit: c.unidad, UnitCode: c.claveUnidad,
            UnitPrice: c.precio, Quantity: c.cantidad, Subtotal: subtotal, ...(c.descuento > 0 ? { Discount: c.descuento } : {}),
            TaxObject: tasa > 0 ? '02' : '01',
            ...(tasa > 0 ? { Taxes: [{ Total: imp, Name: 'IVA', Base: base, Rate: tasa, IsRetention: false }] } : {}),
            Total: r2(base + imp),
        };
    });
    return {
        cfdi: {
            NameId: '1', CfdiType: 'I', Currency: 'MXN', Serie: facturama.CFG.serie, Folio: String(pedido.id),
            ExpeditionPlace: facturama.CFG.lugar,
            PaymentForm: FISCAL.formaPago[pedido.metodo_tipo] || '99',
            PaymentMethod: 'PUE',
            OrderNumber: pedido.numero_orden, Exportation: '01',
            Receiver: { Rfc: fiscales.rfc, Name: fiscales.razon_social, CfdiUse: fiscales.uso_cfdi, FiscalRegime: fiscales.regimen_fiscal, TaxZipCode: fiscales.codigo_postal },
            Items,
        },
        total: r2(Items.reduce((a, i) => a + i.Total, 0)),
    };
}

// Revisa si un pedido se puede facturar
function puedeFacturar(p) {
    if (!p) return 'Pedido no encontrado';
    if (p.estado === 'cancelado') return 'Un pedido cancelado no se factura';
    if (p.pago_estado !== 'pagado') return 'Primero hay que pagar el pedido';
    const ref = p.fecha_confirmacion || p.fecha_pedido;
    if (ref && Date.now() - new Date(ref).getTime() > FISCAL.diasParaFacturar * 86400000) {
        return `Solo se puede facturar dentro de los ${FISCAL.diasParaFacturar} días siguientes al pago`;
    }
    return null;
}

// Timbra la factura de un pedido y la guarda. quien = { cliente_id } o { usuario_id }.
async function facturarPedido(pedidoId, fiscales, quien, req) {
    if (!facturama.configurado()) throw Object.assign(new Error('La facturación electrónica no está configurada en el servidor'), { status: 503, publico: true });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const p = (await client.query('SELECT * FROM pedidos WHERE id = $1 FOR UPDATE', [pedidoId])).rows[0];
        const no = puedeFacturar(p);
        if (no) throw Object.assign(new Error(no), { status: 400, publico: true });
        if (quien.cliente_id && Number(p.cliente_id) !== Number(quien.cliente_id)) throw Object.assign(new Error('Pedido no encontrado'), { status: 404, publico: true });
        const vigente = (await client.query(`SELECT id FROM facturas WHERE pedido_id = $1 AND estado <> 'cancelada'`, [p.id])).rows[0];
        if (vigente) throw Object.assign(new Error('Este pedido ya tiene factura'), { status: 409, publico: true });
        const { cfdi, total } = await armarCFDI(client, p, fiscales);
        const t = await facturama.timbrar(cfdi);
        // Ya timbrada ante el SAT: si guardarla falla, se cancela para que no
        // quede una factura vigente que Kozmok no tiene registrada.
        let f;
        try {
            f = (await client.query(
                `INSERT INTO facturas (pedido_id, cliente_id, facturama_id, uuid, serie, folio, rfc, razon_social, regimen_fiscal, codigo_postal,
                                       uso_cfdi, forma_pago, total, modo, solicitada_por, usuario_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
                [p.id, p.cliente_id, t.id, t.uuid, t.serie, t.folio, fiscales.rfc, fiscales.razon_social, fiscales.regimen_fiscal, fiscales.codigo_postal,
                    fiscales.uso_cfdi, cfdi.PaymentForm, t.total ?? total, facturama.CFG.modo, quien.usuario_id ? 'equipo' : 'cliente', quien.usuario_id || null])).rows[0];
            await registrarProceso(client, p.id, 'factura', `Factura ${t.serie || ''}${t.folio || ''} timbrada (UUID ${t.uuid || '—'}) para ${fiscales.rfc}`, { automatico: !quien.usuario_id, usuarioId: quien.usuario_id || null });
            if (req && quien.usuario_id) {
                await auditar(client, req, { accion: 'factura_emitida', entidad: 'pedido', entidad_id: p.id, despues: { factura: f.id, uuid: f.uuid, rfc: f.rfc, total: f.total } });
            }
            await client.query('COMMIT');
        } catch (eGuardar) {
            await client.query('ROLLBACK').catch(() => {});
            await facturama.cancelar(t.id, '02').catch((ec) => console.error(`CFDI ${t.uuid} timbrado sin guardar y no se pudo cancelar:`, ec.message));
            throw eGuardar;
        }
        // Facturama manda el PDF y XML al correo del cliente (si falla, igual se puede descargar)
        const c = p.cliente_id ? (await pool.query('SELECT correo FROM clientes WHERE id = $1', [p.cliente_id])).rows[0] : null;
        if (c && c.correo) facturama.enviarPorCorreo(t.id, c.correo, `Tu factura del pedido ${p.numero_orden} · Kozmok`).catch(() => {});
        return f;
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
    } finally { client.release(); }
}
const errorFactura = (res, e) => {
    if (!e.publico) throw e;
    res.status(e.status && e.status < 600 ? e.status : 502).json({ message: e.message });
};

app.get('/api/facturacion/config', (req, res) => {
    res.json({ activo: facturama.configurado(), modo: facturama.CFG.modo, regimenes: FISCAL.regimenes, usos: FISCAL.usos, dias: FISCAL.diasParaFacturar,
        ejemplos: facturama.CFG.modo === 'sandbox' ? FISCAL.ejemplosSandbox : [] });
});

app.get('/api/clientes/:id/datos-fiscales', requireCliente, mismoCliente, asyncRoute(async (req, res) => {
    const r = await pool.query('SELECT rfc, razon_social, regimen_fiscal, codigo_postal, uso_cfdi FROM datos_fiscales WHERE cliente_id = $1', [req.params.id]);
    res.json(r.rows[0] || null);
}));
app.put('/api/clientes/:id/datos-fiscales', requireCliente, mismoCliente, asyncRoute(async (req, res) => {
    const v = validarFiscales(req.body || {});
    if (v.error) return res.status(400).json({ message: v.error });
    const d = v.datos;
    await pool.query(
        `INSERT INTO datos_fiscales (cliente_id, rfc, razon_social, regimen_fiscal, codigo_postal, uso_cfdi) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (cliente_id) DO UPDATE SET rfc = $2, razon_social = $3, regimen_fiscal = $4, codigo_postal = $5, uso_cfdi = $6, actualizado = CURRENT_TIMESTAMP`,
        [req.params.id, d.rfc, d.razon_social, d.regimen_fiscal, d.codigo_postal, d.uso_cfdi]);
    res.json({ message: 'Datos fiscales guardados', datos: d });
}));

app.post('/api/pedidos/:id/factura', limiteDinero, requireCliente, asyncRoute(async (req, res) => {
    const v = validarFiscales(req.body || {});
    if (v.error) return res.status(400).json({ message: v.error });
    try {
        const f = await facturarPedido(Number(req.params.id), v.datos, { cliente_id: req.cliente.id }, req);
        if (req.body.guardar) {
            const d = v.datos;
            await pool.query(
                `INSERT INTO datos_fiscales (cliente_id, rfc, razon_social, regimen_fiscal, codigo_postal, uso_cfdi) VALUES ($1,$2,$3,$4,$5,$6)
                 ON CONFLICT (cliente_id) DO UPDATE SET rfc = $2, razon_social = $3, regimen_fiscal = $4, codigo_postal = $5, uso_cfdi = $6, actualizado = CURRENT_TIMESTAMP`,
                [req.cliente.id, d.rfc, d.razon_social, d.regimen_fiscal, d.codigo_postal, d.uso_cfdi]);
        }
        res.status(201).json({ message: `Factura generada. También te la enviamos por correo.`, factura: f });
    } catch (e) { errorFactura(res, e); }
}));

// Descarga del PDF o XML: el cliente dueño del pedido o alguien del equipo
app.get('/api/facturas/:id/:formato(pdf|xml)', asyncRoute(async (req, res) => {
    const f = (await pool.query('SELECT f.*, p.numero_orden FROM facturas f JOIN pedidos p ON p.id = f.pedido_id WHERE f.id = $1', [req.params.id])).rows[0];
    const sc = await seg.leerSesion(req, 'cliente').catch(() => null);
    const su = await seg.leerSesion(req, 'usuario').catch(() => null);
    const equipo = su ? (await pool.query('SELECT activo FROM usuarios WHERE id = $1', [su.usuario_id])).rows[0] : null;
    const permitido = f && ((sc && Number(sc.cliente_id) === Number(f.cliente_id)) || (equipo && equipo.activo));
    if (!permitido) return res.status(404).json({ message: 'Factura no encontrada' });
    try {
        const a = await facturama.descargar(f.facturama_id, req.params.formato);
        res.set('Content-Type', a.tipo);
        res.set('Content-Disposition', `attachment; filename="Factura-${f.serie || 'KZ'}${f.folio || f.id}-${f.numero_orden}.${req.params.formato}"`);
        res.set('Cache-Control', 'private, no-store');
        res.send(a.contenido);
    } catch (e) { errorFactura(res, e); }
}));


// =========================================================
// DEVOLUCIONES
//   Cliente (detalle del pedido entregado, hasta DEVOLUCION_DIAS):
//     GET  /api/pedidos/:id/devolucion          qué puede devolver y cuánto le toca
//     POST /api/pedidos/:id/devolucion          solicitar
//     POST /api/devoluciones/:id/cancelar       retirar su solicitud
//   Equipo (Panel > Devoluciones):
//     GET  /api/admin/devoluciones
//     POST /api/admin/devoluciones/:id/revisar  aprobar / rechazar
//     POST /api/admin/devoluciones/:id/recibir  llegó el paquete: ¿vuelve a venta?
//     POST /api/admin/devoluciones/:id/cerrar   reembolsar o enviar el cambio
//   El monto lo calcula el servidor con lo que realmente se pagó por cada pieza
//   (promociones, garantía, IVA y puntos repartidos) y no cambia después.
// =========================================================
// El producto de cambio sale con la misma paquetería que eligió el cliente en
// su compra (o la aliada más barata si no eligió) y a la misma dirección.
async function datosGuiaCambio(d) {
    const p = (await pool.query('SELECT * FROM pedidos WHERE id = $1', [d.pedido_id])).rows[0];
    const items = (await pool.query(`SELECT di.cantidad, di.monto, p.nombre, p.stock, p.peso_kg, p.largo_cm, p.ancho_cm, p.alto_cm, p.tipo_componente, c.nombre AS categoria
                                     FROM devolucion_items di JOIN productos p ON p.id = di.producto_id LEFT JOIN categorias c ON c.id = p.categoria_id WHERE di.devolucion_id = $1`, [d.id])).rows;
    const destino = p.direccion_envio ? await destinoSugerido(p) : null;
    return { p, items, destino, cajas: cajasDeProductos(items), contenido: (items[0] ? items[0].nombre : 'Equipo de cómputo').slice(0, 60),
        valor: redondear(items.reduce((a, i) => a + Number(i.monto || 0), 0)) };
}
async function generarGuiaCambio(d, extra) {
    exigirEnvia();
    const x = await datosGuiaCambio(d);
    if (!x.destino) throw new Error('El pedido no tiene dirección de envío: captura la guía a mano');
    const falta = x.items.find((i) => i.stock < i.cantidad);
    if (falta) throw new Error(`No hay existencias de "${falta.nombre}" para el cambio; ofrécele el reembolso`);
    const destino = completarDestino(x.destino, extra);
    const base = { destino, paquete: x.cajas, contenido: x.contenido, valor: x.valor, referencia: d.folio };
    let g = null, nombre = null;
    if (x.p.envio_carrier) {
        try {
            g = await envia.generar({ ...base, carrier: x.p.envio_carrier, servicio: x.p.envio_servicio, yaElegida: true });
            nombre = String(x.p.envio_servicio_nombre || '').split(' · ').slice(1).join(' · ');
        } catch (e) {
            // Solo si la paquetería la rechazó (400). Si no respondió, la guía
            // pudo haberse creado: no se genera otra.
            if (e.status !== 400 || envia.faltaDestino(destino).length) throw e;
        }
    }
    if (!g) {
        const { opciones } = await envia.cotizar(base);
        if (!opciones.length) throw new Error('Ninguna paquetería dio precio para este envío; captura la guía a mano');
        g = await envia.generar({ ...base, carrier: opciones[0].carrier, servicio: opciones[0].servicio });
        nombre = opciones[0].descripcion;
    }
    return { g, servicioNombre: String(nombre || g.servicio).slice(0, 120), destino, cajas: x.cajas };
}
// Guía del cambio para el cliente y el panel.
const SQL_GUIA_CAMBIO = `d.guia, d.transportista, (SELECT json_build_object('servicio', e.servicio_nombre, 'etiqueta_url', e.etiqueta_url, 'rastreo_url', e.rastreo_url, 'costo', e.costo)
                          FROM envios_paqueteria e WHERE e.devolucion_id = d.id AND NOT e.cancelada AND NOT e.cancelacion_pendiente ORDER BY e.id DESC LIMIT 1) AS envio_cambio`;
async function rastreoDeDevolucion(d, opciones) {
    const e = (await pool.query(`SELECT * FROM envios_paqueteria WHERE devolucion_id = $1 AND NOT cancelada AND NOT cancelacion_pendiente ORDER BY id DESC LIMIT 1`, [d.id])).rows[0];
    return e ? rastreoDeEnvio(e, opciones) : { con_recorrido: false, guia: d.guia };
}

const DEV = {
    dias: Number(process.env.DEVOLUCION_DIAS) || 30,
    umbralAdmin: Number(process.env.DEVOLUCION_UMBRAL_ADMIN) || 3000,   // reembolsos mayores: solo administrador
    motivos: {
        defectuoso: 'Llegó defectuoso o falla', danado_envio: 'Llegó dañado por el envío', equivocado: 'Me llegó un producto distinto',
        no_satisface: 'No me convenció (sin usar, en su empaque)', otro: 'Otro motivo',
    },
    culpaTienda: ['defectuoso', 'danado_envio', 'equivocado'],   // en estos casos también se devuelve el envío
    vias: { paypal: 'A tu PayPal o tarjeta', monedero: 'A tu monedero Kozmok (al momento)', transferencia: 'Por transferencia (te contactamos para tus datos)' },
    estados: { solicitada: 'Solicitada', aprobada: 'Aprobada: envía el producto', rechazada: 'Rechazada', recibida: 'Recibida, en revisión', reembolsada: 'Reembolsada', cambiada: 'Cambio enviado', cancelada: 'Cancelada' },
};
const viasDevolucion = (metodoTipo) => metodoTipo === 'paypal' ? ['paypal', 'monedero'] : metodoTipo === 'monedero' ? ['monedero'] : ['monedero', 'transferencia'];

// Qué se puede devolver de un pedido y cuánto vale cada pieza
async function opcionesDevolucion(db, pedido) {
    const items = (await db.query(
        `SELECT pi.id AS pedido_item_id, pi.producto_id, pi.cantidad, pi.subtotal, pi.descuento, pi.garantia_costo,
                p.nombre, p.imagen_url, p.activo,
                COALESCE((SELECT SUM(di.cantidad) FROM devolucion_items di JOIN devoluciones d ON d.id = di.devolucion_id
                          WHERE di.pedido_item_id = pi.id AND d.estado NOT IN ('rechazada','cancelada')), 0)::int AS devueltas
         FROM pedido_items pi LEFT JOIN productos p ON p.id = pi.producto_id WHERE pi.pedido_id = $1 ORDER BY pi.id`, [pedido.id])).rows;
    const neto = (i) => Number(i.subtotal) - Number(i.descuento || 0) + Number(i.garantia_costo || 0);
    const base = items.reduce((a, i) => a + neto(i), 0);
    const pagadoProductos = Math.max(0, Number(pedido.total) - Number(pedido.envio || 0));
    const factor = base > 0 ? pagadoProductos / base : 0;
    const lista = items.map((i) => ({
        pedido_item_id: i.pedido_item_id, producto_id: i.producto_id, nombre: i.nombre, imagen_url: i.imagen_url, activo: i.activo,
        cantidad: i.cantidad, devueltas: i.devueltas, disponibles: Math.max(0, i.cantidad - i.devueltas),
        monto_unitario: redondear(neto(i) / i.cantidad * factor),
    }));
    let razon = null;
    const limite = pedido.fecha_entrega ? new Date(new Date(pedido.fecha_entrega).getTime() + DEV.dias * 86400000) : null;
    if (pedido.estado !== 'entregado') razon = 'Podrás pedir una devolución cuando el pedido esté entregado. Si aún no lo recibes, puedes cancelarlo o escribirnos en Soporte.';
    else if (limite && Date.now() > limite.getTime()) razon = `El plazo de ${DEV.dias} días para devoluciones terminó el ${limite.toLocaleDateString('es-MX')}. Si es por garantía, escríbenos en Soporte.`;
    else if (!lista.some((i) => i.disponibles > 0)) razon = 'Ya pediste la devolución de todos los productos de este pedido.';
    return { items: lista, razon, limite, vias: viasDevolucion(pedido.metodo_tipo) };
}

async function avisarDevolucion(dev, titulo, texto) {
    if (!correo.configurado() || !dev.cliente_id) return;
    const c = (await pool.query('SELECT nombre, correo FROM clientes WHERE id = $1', [dev.cliente_id])).rows[0];
    if (!c || !c.correo) return;
    await enviarCorreo(pool, {
        para: c.correo, tipo: 'pedido', cliente_id: dev.cliente_id, pedido_id: dev.pedido_id,
        asunto: `${titulo} · ${dev.folio}`,
        cuerpo: `Hola ${c.nombre.split(' ')[0]}:\n\n${texto}\n\nFolio de tu devolución: ${dev.folio}. Puedes ver cómo va en Mi cuenta > Devoluciones.`,
        boton: { texto: 'Ver mi devolución', url: `${urlBase(null)}/devoluciones.html` },
    }).catch(() => {});
    avisarPronto();
}

app.get('/api/pedidos/:id/devolucion', requireCliente, asyncRoute(async (req, res) => {
    const p = (await pool.query('SELECT * FROM pedidos WHERE id = $1 AND cliente_id = $2', [req.params.id, req.cliente.id])).rows[0];
    if (!p) return res.status(404).json({ message: 'Pedido no encontrado' });
    const o = await opcionesDevolucion(pool, p);
    const devs = (await pool.query(
        `SELECT d.id, d.folio, d.estado, d.motivo, d.resolucion, d.reembolso_via, d.monto, d.incluye_envio, d.nota_equipo, d.fecha, d.fecha_cierre,
                COALESCE(json_agg(json_build_object('nombre', p.nombre, 'cantidad', di.cantidad)) FILTER (WHERE di.id IS NOT NULL), '[]') AS items
         FROM devoluciones d LEFT JOIN devolucion_items di ON di.devolucion_id = d.id LEFT JOIN productos p ON p.id = di.producto_id
         WHERE d.pedido_id = $1 GROUP BY d.id ORDER BY d.id DESC`, [p.id])).rows;
    res.json({ ...o, envio: Number(p.envio || 0), dias: DEV.dias, motivos: DEV.motivos, vias_txt: DEV.vias, estados: DEV.estados, devoluciones: devs,
               abierta: devs.some((d) => ['solicitada', 'aprobada', 'recibida'].includes(d.estado)) });
}));

// Mis devoluciones (sección propia en la cuenta del cliente): todas sus
// devoluciones con sus fechas, y los pedidos que todavía puede devolver.
app.get('/api/clientes/:id/devoluciones', asyncRoute(async (req, res) => {
    const devs = (await pool.query(
        `SELECT d.id, d.folio, d.estado, d.motivo, d.descripcion, d.resolucion, d.reembolso_via, d.monto, d.incluye_envio, d.nota_equipo, d.reembolso_ref, ${SQL_GUIA_CAMBIO},
                d.fecha, d.fecha_revision, d.fecha_recibida, d.fecha_cierre, pe.id AS pedido_id, pe.numero_orden,
                COALESCE(json_agg(json_build_object('nombre', p.nombre, 'cantidad', di.cantidad, 'imagen_url', p.imagen_url, 'producto_id', di.producto_id) ORDER BY di.id)
                         FILTER (WHERE di.id IS NOT NULL), '[]') AS items
         FROM devoluciones d JOIN pedidos pe ON pe.id = d.pedido_id
         LEFT JOIN devolucion_items di ON di.devolucion_id = d.id LEFT JOIN productos p ON p.id = di.producto_id
         WHERE d.cliente_id = $1 GROUP BY d.id, pe.id ORDER BY d.id DESC`, [req.params.id])).rows;
    const entregados = (await pool.query(
        `SELECT * FROM pedidos WHERE cliente_id = $1 AND estado = 'entregado' AND fecha_entrega > CURRENT_TIMESTAMP - ($2 || ' days')::interval
         ORDER BY fecha_entrega DESC LIMIT 15`, [req.params.id, String(DEV.dias)])).rows;
    const elegibles = [];
    for (const pe of entregados) {
        const o = await opcionesDevolucion(pool, pe);
        if (o.razon) continue;
        const abierta = devs.some((d) => d.pedido_id === pe.id && ['solicitada', 'aprobada', 'recibida'].includes(d.estado));
        elegibles.push({ id: pe.id, numero_orden: pe.numero_orden, fecha_entrega: pe.fecha_entrega, limite: o.limite, abierta,
            items: o.items.filter((i) => i.disponibles > 0).map((i) => ({ nombre: i.nombre, disponibles: i.disponibles, imagen_url: i.imagen_url })) });
    }
    for (const d of devs) if (d.envio_cambio) d.envio_cambio = { servicio: d.envio_cambio.servicio, rastreo_url: d.envio_cambio.rastreo_url };   // el costo es interno
    res.json({ devoluciones: devs, elegibles, estados: DEV.estados, motivos: DEV.motivos, vias: DEV.vias, dias: DEV.dias,
        direccion: process.env.DEVOLUCIONES_DIRECCION || null });
}));

app.post('/api/pedidos/:id/devolucion', limiteDinero, requireCliente, asyncRoute(async (req, res) => {
    const b = req.body || {};
    const motivo = DEV.motivos[b.motivo] ? b.motivo : null;
    const descripcion = String(b.descripcion || '').trim().slice(0, 2000);
    const resolucion = b.resolucion === 'cambio' ? 'cambio' : 'reembolso';
    if (!motivo) return res.status(400).json({ message: 'Elige el motivo de la devolución' });
    if (descripcion.length < 15) return res.status(400).json({ message: 'Cuéntanos qué pasó (al menos 15 caracteres)' });
    if (motivo === 'no_satisface' && !b.condicion) return res.status(400).json({ message: 'Para devolver un producto que no te convenció debe estar sin usar y en su empaque original' });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const p = (await client.query('SELECT * FROM pedidos WHERE id = $1 AND cliente_id = $2 FOR UPDATE', [req.params.id, req.cliente.id])).rows[0];
        if (!p) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Pedido no encontrado' }); }
        const o = await opcionesDevolucion(client, p);
        if (o.razon) { await client.query('ROLLBACK'); return res.status(400).json({ message: o.razon }); }
        const abierta = (await client.query(`SELECT folio FROM devoluciones WHERE pedido_id = $1 AND estado IN ('solicitada','aprobada','recibida')`, [p.id])).rows[0];
        if (abierta) { await client.query('ROLLBACK'); return res.status(400).json({ message: `Ya tienes la devolución ${abierta.folio} en curso para este pedido` }); }
        const via = resolucion === 'cambio' ? null : (o.vias.includes(b.reembolso_via) ? b.reembolso_via : null);
        if (resolucion === 'reembolso' && !via) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Elige cómo quieres tu reembolso' }); }
        const partidas = [];
        for (const it of Array.isArray(b.items) ? b.items : []) {
            const x = o.items.find((i) => i.pedido_item_id === Number(it.pedido_item_id));
            const cant = Math.floor(Number(it.cantidad));
            if (!x || !(cant > 0)) continue;
            if (cant > x.disponibles) { await client.query('ROLLBACK'); return res.status(400).json({ message: `De "${x.nombre}" puedes devolver hasta ${x.disponibles}` }); }
            partidas.push({ ...x, cant, monto: redondear(x.monto_unitario * cant) });
        }
        if (!partidas.length) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Elige qué productos quieres devolver' }); }
        // Si fue culpa de la tienda y se devuelve todo lo que quedaba, también se reembolsa el envío
        const todo = o.items.every((i) => (partidas.find((x) => x.pedido_item_id === i.pedido_item_id) || { cant: 0 }).cant === i.disponibles);
        const sinDevolverAntes = o.items.every((i) => i.devueltas === 0);
        const incluyeEnvio = resolucion === 'reembolso' && DEV.culpaTienda.includes(motivo) && todo && sinDevolverAntes && Number(p.envio) > 0;
        const monto = redondear(partidas.reduce((a, x) => a + x.monto, 0) + (incluyeEnvio ? Number(p.envio) : 0));
        const folio = 'DEV-' + String((await client.query("SELECT nextval('folio_devolucion_seq') AS n")).rows[0].n).padStart(5, '0');
        const d = (await client.query(
            `INSERT INTO devoluciones (folio, pedido_id, cliente_id, motivo, descripcion, resolucion, reembolso_via, monto, incluye_envio)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
            [folio, p.id, req.cliente.id, motivo, descripcion, resolucion, via, monto, incluyeEnvio])).rows[0];
        for (const x of partidas) {
            await client.query('INSERT INTO devolucion_items (devolucion_id, pedido_item_id, producto_id, cantidad, monto) VALUES ($1,$2,$3,$4,$5)',
                [d.id, x.pedido_item_id, x.producto_id, x.cant, x.monto]);
        }
        await client.query(`INSERT INTO interacciones (cliente_id, tipo, descripcion, origen) VALUES ($1, 'soporte', $2, 'cliente')`,
            [req.cliente.id, `Solicitó la devolución ${folio} del pedido ${p.numero_orden} (${DEV.motivos[motivo]}; ${resolucion === 'cambio' ? 'quiere cambio' : 'reembolso ' + formatoMXN(monto)})`]);
        await client.query('COMMIT');
        avisarDevolucion(d, 'Recibimos tu solicitud de devolución',
            `Recibimos tu solicitud para ${resolucion === 'cambio' ? 'cambiar' : 'devolver'} ${partidas.map((x) => `${x.cant} × ${x.nombre}`).join(', ')} del pedido ${p.numero_orden}.`
            + (resolucion === 'reembolso' ? ` Si se aprueba, te reembolsaremos ${formatoMXN(monto)} (${DEV.vias[via].toLowerCase()}).` : '')
            + ' La revisamos en 1 a 2 días hábiles y te avisamos por correo cómo enviarnos el producto.');
        res.status(201).json({ message: `Solicitud ${folio} enviada. Te avisamos por correo cuando la revisemos.`, devolucion: d });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
}));

// Recorrido del cambio que se le envió
app.get('/api/devoluciones/:id/rastreo', requireCliente, asyncRoute(async (req, res) => {
    const d = (await pool.query('SELECT * FROM devoluciones WHERE id = $1 AND cliente_id = $2', [req.params.id, req.cliente.id])).rows[0];
    if (!d) return res.status(404).json({ message: 'Devolución no encontrada' });
    res.json(await rastreoDeDevolucion(d, { forzar: req.query.actualizar === '1' }));
}));

app.post('/api/devoluciones/:id/cancelar', requireCliente, asyncRoute(async (req, res) => {
    const d = (await pool.query('SELECT * FROM devoluciones WHERE id = $1 AND cliente_id = $2', [req.params.id, req.cliente.id])).rows[0];
    if (!d) return res.status(404).json({ message: 'Devolución no encontrada' });
    if (!['solicitada', 'aprobada'].includes(d.estado)) return res.status(400).json({ message: 'Esta devolución ya no se puede cancelar' });
    await pool.query(`UPDATE devoluciones SET estado = 'cancelada', nota_equipo = COALESCE(nota_equipo || ' · ', '') || 'Cancelada por el cliente' WHERE id = $1`, [d.id]);
    res.json({ message: `Cancelaste la devolución ${d.folio}` });
}));


// =========================================================
// PAYPAL (cuenta PayPal o tarjeta) — sandbox: sin dinero real
//   GET  /api/pagos/paypal/config            si está activo y el client-id público
//   POST /api/pagos/paypal/orden   {pedido_id}           crea la orden en PayPal
//   POST /api/pagos/paypal/capturar {pedido_id, orden_id} cobra y confirma el pedido
//   POST /api/monedero/paypal/orden {monto}               recarga del monedero
//   POST /api/monedero/paypal/capturar {orden_id}
// El monto SIEMPRE lo calcula el servidor; al cobrar se compara con lo que
// PayPal dice que cobró (monto, moneda y referencia) antes de dar nada.
// =========================================================
app.get('/api/pagos/paypal/config', (req, res) => {
    res.json({ activo: paypal.configurado(), client_id: paypal.configurado() ? paypal.CFG.clientId : null,
               moneda: paypal.CFG.moneda, modo: paypal.CFG.modo, minutos_para_pagar: METODOS_TIENDA.paypal.minutos,
               spei: speiConfigurado() });   // la tienda también lo usa para saber si ofrece transferencia
});
// Historial de pagos con PayPal / tarjeta del cliente (para "Formas de pago")
app.get('/api/pagos/paypal/mios', requireCliente, asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT pp.tipo, pp.estado, pp.monto, pp.moneda, pp.modo, pp.captura_id, pp.fecha, pp.fecha_captura, pp.fecha_reembolso, p.numero_orden
         FROM pagos_paypal pp LEFT JOIN pedidos p ON p.id = pp.pedido_id
         WHERE pp.cliente_id = $1 AND pp.estado IN ('capturada','reembolsada','pendiente','fallida')
         ORDER BY pp.id DESC LIMIT 100`, [req.cliente.id]);
    res.json(r.rows);
}));
const sinPayPal = (res) => res.status(503).json({ message: 'El pago con PayPal o tarjeta no está disponible por ahora.' });
const errorPago = (res, e) => res.status(e.status && e.status < 600 ? e.status : 502).json({ message: e.publico ? e.message : 'No se pudo completar el pago con PayPal', reintentar: !!e.reintentar });

app.post('/api/pagos/paypal/orden', limiteDinero, requireCliente, asyncRoute(async (req, res) => {
    if (!paypal.configurado()) return sinPayPal(res);
    const p = (await pool.query('SELECT * FROM pedidos WHERE id = $1 AND cliente_id = $2', [Number(req.body.pedido_id), req.cliente.id])).rows[0];
    if (!p) return res.status(404).json({ message: 'Pedido no encontrado' });
    if (p.metodo_tipo !== 'paypal') return res.status(400).json({ message: 'Este pedido no se paga con PayPal' });
    if (p.estado === 'cancelado') return res.status(400).json({ message: 'El pedido se canceló (venció el tiempo para pagar). Vuelve a hacer tu compra.' });
    if (p.pago_estado === 'pagado') return res.status(400).json({ message: 'Este pedido ya está pagado' });
    // Reutiliza la orden que ya se había creado si sigue abierta y por el mismo monto
    const previa = (await pool.query(
        `SELECT orden_id FROM pagos_paypal WHERE pedido_id = $1 AND estado = 'creada' AND monto = $2 ORDER BY id DESC LIMIT 1`, [p.id, p.total])).rows[0];
    if (previa) {
        try {
            const o = await paypal.verOrden(previa.orden_id);
            if (['CREATED', 'SAVED', 'APPROVED', 'PAYER_ACTION_REQUIRED'].includes(o.status)) return res.json({ id: previa.orden_id });
        } catch { /* se crea otra */ }
    }
    try {
        const n = (await pool.query('SELECT COUNT(*)::int AS n FROM pagos_paypal WHERE pedido_id = $1', [p.id])).rows[0].n;
        const o = await paypal.crearOrden({ monto: p.total, referencia: `pedido-${p.id}`, factura: n ? `${p.numero_orden}-${n}` : p.numero_orden,
            descripcion: `Pedido ${p.numero_orden} en Kozmok`, requestId: `kz-ped-${p.id}-${n}` });
        await pool.query(
            `INSERT INTO pagos_paypal (orden_id, tipo, cliente_id, pedido_id, monto, moneda, modo) VALUES ($1,'pedido',$2,$3,$4,$5,$6)
             ON CONFLICT (orden_id) DO NOTHING`, [o.id, req.cliente.id, p.id, p.total, paypal.CFG.moneda, paypal.CFG.modo]);
        res.json({ id: o.id });
    } catch (e) { errorPago(res, e); }
}));

app.post('/api/pagos/paypal/capturar', limiteDinero, requireCliente, asyncRoute(async (req, res) => {
    if (!paypal.configurado()) return sinPayPal(res);
    const ordenId = String(req.body.orden_id || '');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Se bloquea el pedido mientras se cobra: si en ese momento vencía, la
        // tarea de pagos vencidos espera y no lo cancela a medio cobro.
        const p = (await client.query('SELECT * FROM pedidos WHERE id = $1 AND cliente_id = $2 FOR UPDATE', [Number(req.body.pedido_id), req.cliente.id])).rows[0];
        const pp = (await client.query('SELECT * FROM pagos_paypal WHERE orden_id = $1 FOR UPDATE', [ordenId])).rows[0];
        if (!p || !pp || Number(pp.pedido_id) !== Number(p.id)) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Pago no encontrado' }); }
        if (p.pago_estado === 'pagado') { await client.query('ROLLBACK'); return res.json({ message: 'El pedido ya estaba pagado', pedido: p }); }
        if (p.estado === 'cancelado') { await client.query('ROLLBACK'); return res.status(400).json({ message: 'El pedido se canceló antes de pagarse. No se hizo ningún cargo.' }); }

        const cap = await paypal.capturarOrden(ordenId, { requestId: `kz-cap-${pp.id}` });
        const coincide = cap.referencia === `pedido-${p.id}` && cap.moneda === paypal.CFG.moneda
            && Math.abs(Number(cap.monto) - Number(p.total)) < 0.005;
        if (cap.estado === 'COMPLETED' && !coincide) {
            // No debería pasar nunca (el monto lo fija el servidor); si pasa, se devuelve.
            await paypal.reembolsar(cap.captura_id, { nota: 'Monto distinto al del pedido', requestId: `kz-ref-cap-${pp.id}` }).catch(() => {});
            await client.query(`UPDATE pagos_paypal SET captura_id = $2, estado = 'fallida', detalle = $3 WHERE id = $1`, [pp.id, cap.captura_id, JSON.stringify({ motivo: 'monto_distinto', cap: { monto: cap.monto, moneda: cap.moneda, ref: cap.referencia } })]);
            await client.query('COMMIT');
            seg.registrarEvento(req, { tipo: 'pago_inconsistente', severidad: 'alta', detalle: `PayPal ${ordenId} cobró ${cap.monto} ${cap.moneda} para ${p.numero_orden} (${p.total})`, cliente_id: req.cliente.id });
            return res.status(409).json({ message: 'El cobro de PayPal no coincidió con el pedido y se devolvió. Intenta de nuevo.' });
        }
        if (cap.estado !== 'COMPLETED') {
            await client.query(`UPDATE pagos_paypal SET captura_id = $2, estado = $3, detalle = $4 WHERE id = $1`,
                [pp.id, cap.captura_id, cap.estado === 'PENDING' ? 'pendiente' : 'fallida', JSON.stringify({ estado: cap.estado, motivo: cap.motivo_pendiente })]);
            if (cap.estado === 'PENDING') {
                // Mientras PayPal lo revisa el pedido no vence (si venciera se
                // cancelaría y PayPal podría cobrarlo después). La tarea
                // conciliarPayPalPendientes lo confirma o lo libera.
                await client.query('UPDATE pedidos SET pago_vence = NULL WHERE id = $1', [p.id]);
                await registrarProceso(client, p.id, 'pago', `PayPal dejó el pago en revisión (${cap.captura_id})`, { automatico: true });
            }
            await client.query('COMMIT');
            return res.status(402).json({ message: cap.estado === 'PENDING'
                ? 'PayPal dejó el pago en revisión. Te avisaremos cuando se confirme; tu pedido sigue apartado.'
                : 'PayPal no aprobó el pago. Intenta con otra tarjeta o cuenta.' });
        }
        const puntos_ganados = await confirmarPedidoPayPal(client, p, pp, cap);
        await client.query('COMMIT');
        avisarPronto();
        res.json({ message: 'Pago confirmado', pedido_id: p.id, numero_orden: p.numero_orden, puntos_ganados, captura_id: cap.captura_id, modo: paypal.CFG.modo });
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        if (e.paypal || e.publico) return errorPago(res, e);
        throw e;
    } finally { client.release(); }
}));

app.get('/api/pedidos/cliente/:clienteId', requireCliente, mismoCliente, asyncRoute(async (req, res) => {
    const result = await pool.query(
        `SELECT p.*, STRING_AGG(pr.nombre, ', ') AS productos,
                (SELECT json_build_object('id', f.id, 'estado', f.estado, 'uuid', f.uuid, 'serie', f.serie, 'folio', f.folio, 'rfc', f.rfc, 'modo', f.modo)
                   FROM facturas f WHERE f.pedido_id = p.id ORDER BY f.id DESC LIMIT 1) AS factura,
                EXISTS (SELECT 1 FROM envios_paqueteria e WHERE e.pedido_id = p.id AND e.devolucion_id IS NULL AND NOT e.cancelada AND NOT e.cancelacion_pendiente) AS con_recorrido
         FROM pedidos p LEFT JOIN pedido_items pi ON p.id = pi.pedido_id
         LEFT JOIN productos pr ON pi.producto_id = pr.id
         WHERE p.cliente_id = $1 AND NOT COALESCE(p.regresado_carrito, FALSE) GROUP BY p.id ORDER BY p.fecha_pedido DESC`,
        [req.cliente.id]
    );
    res.json(result.rows.map((p) => ({ ...p, ticket_categorias: categoriasTicketDePedido(p) })));
}));

// Para qué categorías de ticket se puede elegir un pedido: una garantía o
// devolución solo de algo que ya se entregó (devolución dentro de su plazo),
// facturación de lo pagado (o ya facturado). "Un pedido" acepta cualquiera,
// también cancelados (p. ej. un reembolso que no llegó). La misma regla
// filtra la lista del cliente y se valida al crear el ticket.
function categoriasTicketDePedido(p) {
    const cats = ['pedido', 'general'];
    if (p.estado === 'entregado') {
        cats.push('garantia');
        const entrega = p.fecha_entrega || p.fecha_actualizacion;
        if (entrega && Date.now() - new Date(entrega).getTime() <= DEV.dias * 86400000) cats.push('devolucion');
    }
    if ((p.pago_estado === 'pagado' && p.estado !== 'cancelado') || p.factura) cats.push('facturacion');
    return cats;
}

// Detalle de un pedido: el cliente dueño o el equipo interno. A un cliente
// que pide un pedido ajeno se le responde igual que si no existiera.
app.get('/api/pedidos/:id/detalle', asyncRoute(async (req, res) => {
    const quien = await quienLlama(req);
    if (!quien) return res.status(401).json({ message: 'Inicia sesión para continuar' });
    const pedido = await pool.query('SELECT * FROM pedidos WHERE id = $1', [req.params.id]);
    if (pedido.rows.length === 0) return res.status(404).json({ message: 'Pedido no encontrado' });
    if (quien.tipo === 'cliente' && Number(pedido.rows[0].cliente_id) !== Number(quien.id)) {
        seg.registrarEvento(req, { tipo: 'acceso_ajeno', severidad: 'media', cliente_id: quien.id, detalle: `Intentó ver el pedido #${req.params.id}, que no es suyo` });
        return res.status(404).json({ message: 'Pedido no encontrado' });
    }
    const items = await pool.query(
        `SELECT pi.*, p.nombre, p.imagen_url, p.activo FROM pedido_items pi JOIN productos p ON pi.producto_id = p.id WHERE pi.pedido_id = $1`,
        [req.params.id]
    );
    const garantias = await pool.query(
        `SELECT g.folio, g.codigo, g.plan, g.meses, g.costo, g.inicio, g.vence, g.estado, pr.nombre AS producto
         FROM garantias g LEFT JOIN productos pr ON pr.id = g.producto_id
         WHERE g.pedido_id = $1 ORDER BY g.id`,
        [req.params.id]
    );
    const pts = await pool.query(`SELECT COALESCE(SUM(puntos), 0)::int AS n FROM movimientos_puntos WHERE pedido_id = $1 AND tipo = 'ganado'`, [req.params.id]);
    const ped = { ...pedido.rows[0] };
    if (quien.tipo === 'cliente') delete ped.envio_costo_paqueteria;   // lo que cuesta a la tienda es interno
    res.json({ ...ped, items: items.rows, garantias: garantias.rows, puntos_ganados: pts.rows[0].n });
}));

// Recorrido del paquete de un pedido (cliente dueño o equipo). Solo para
// guías generadas con la paquetería; con guía capturada a mano solo hay enlace.
app.get('/api/pedidos/:id/rastreo', asyncRoute(async (req, res) => {
    const quien = await quienLlama(req);
    if (!quien) return res.status(401).json({ message: 'Inicia sesión para continuar' });
    const p = (await pool.query('SELECT * FROM pedidos WHERE id = $1', [req.params.id])).rows[0];
    if (!p || (quien.tipo === 'cliente' && Number(p.cliente_id) !== Number(quien.id))) return res.status(404).json({ message: 'Pedido no encontrado' });
    if (quien.tipo === 'cliente' && !['enviado', 'entregado'].includes(p.estado)) return res.json({ con_recorrido: false });
    res.json(await rastreoDePedido(p, { forzar: req.query.actualizar === '1' }));
}));

// Recibo / comprobante de un pedido. Lo puede ver el cliente dueño o
// cualquier usuario interno (administrador, ventas o logística).
app.get('/api/pedidos/:id/recibo', asyncRoute(async (req, res) => {
    // Lo ve el equipo interno (sesión del panel) o el cliente dueño.
    let quien = null;
    const su = await seg.leerSesion(req, 'usuario');
    if (su) {
        const u = await pool.query('SELECT id, activo FROM usuarios WHERE id = $1', [su.usuario_id]);
        if (u.rows[0] && u.rows[0].activo) quien = { tipo: 'usuario', id: Number(su.usuario_id) };
    }
    if (!quien) {
        const sc = await seg.leerSesion(req, 'cliente');
        if (sc) quien = { tipo: 'cliente', id: Number(sc.cliente_id) };
    }
    if (!quien) return res.status(401).json({ message: 'Inicia sesión para ver el comprobante' });

    const pr = await pool.query(
        `SELECT p.*, COALESCE(c.nombre, 'Cliente eliminado') AS cliente_nombre, c.correo AS cliente_correo
         FROM pedidos p LEFT JOIN clientes c ON c.id = p.cliente_id WHERE p.id = $1`,
        [req.params.id]
    );
    if (pr.rows.length === 0) return res.status(404).json({ message: 'Pedido no encontrado' });
    const pedido = pr.rows[0];
    if (quien.tipo === 'cliente' && quien.id !== Number(pedido.cliente_id)) {
        seg.registrarEvento(req, { tipo: 'acceso_ajeno', severidad: 'media', cliente_id: quien.id, detalle: `Intentó ver el comprobante del pedido #${pedido.id}` });
        return res.status(403).json({ message: 'Este comprobante no es de tu cuenta' });
    }

    const items = await pool.query(
        `SELECT pi.cantidad, pi.precio_unitario, pi.subtotal, pi.garantia_plan, pi.garantia_meses, pi.garantia_costo, p.nombre
         FROM pedido_items pi JOIN productos p ON p.id = pi.producto_id
         WHERE pi.pedido_id = $1 ORDER BY pi.id`,
        [req.params.id]
    );
    const garantias = await pool.query(
        `SELECT g.folio, g.codigo, g.plan, g.meses, g.costo, g.inicio, g.vence, g.estado, pr.nombre AS producto
         FROM garantias g LEFT JOIN productos pr ON pr.id = g.producto_id
         WHERE g.pedido_id = $1 ORDER BY g.id`,
        [req.params.id]
    );
    const pts = await pool.query(
        `SELECT tipo, puntos, motivo FROM movimientos_puntos WHERE pedido_id = $1 ORDER BY id`,
        [req.params.id]
    );
    const ganados = pts.rows.filter((r) => r.tipo === 'ganado').reduce((a, r) => a + r.puntos, 0);
    const canjeados = -pts.rows.filter((r) => r.tipo === 'canjeado').reduce((a, r) => a + r.puntos, 0);

    res.json({
        ...pedido,
        items: items.rows,
        garantias: garantias.rows,
        puntos_ganados: ganados,
        puntos_canjeados: canjeados,
        emisor: { ...EMPRESA },
    });
}));

// =========================================================
// PERFIL DE CLIENTE (tienda) — cada quien solo ve/edita lo suyo
// =========================================================
app.use('/api/clientes/:id', requireCliente, mismoCliente);

// ---------------------------------------------------------
// Avisos de la cuenta (campana de la tienda). La tienda pregunta cada
// ~20 s con ?desde=<último id>; si hay algo nuevo, avisa y actualiza la
// página que está abierta.
// ---------------------------------------------------------
app.get('/api/notificaciones', requireCliente, asyncRoute(async (req, res) => {
    const desde = Number(req.query.desde) || 0;
    const [items, nl] = await Promise.all([
        pool.query(`SELECT id, categoria, titulo, cuerpo, url, leida, fecha FROM notificaciones_cliente
                    WHERE cliente_id = $1 ${desde ? 'AND id > $2' : ''} ORDER BY id DESC LIMIT 30`, desde ? [req.cliente.id, desde] : [req.cliente.id]),
        pool.query('SELECT COUNT(*)::int AS n, COALESCE(MAX(id), 0)::int AS ultimo FROM notificaciones_cliente WHERE cliente_id = $1 AND NOT leida', [req.cliente.id]),
    ]);
    const ultimo = (await pool.query('SELECT COALESCE(MAX(id), 0)::int AS u FROM notificaciones_cliente WHERE cliente_id = $1', [req.cliente.id])).rows[0].u;
    res.set('Cache-Control', 'no-store');
    res.json({ no_leidas: nl.rows[0].n, ultimo_id: ultimo, items: items.rows });
}));
app.post('/api/notificaciones/leer', requireCliente, asyncRoute(async (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter((x) => Number.isInteger(x) && x > 0).slice(0, 100) : [];
    if (req.body.todas) await pool.query('UPDATE notificaciones_cliente SET leida = TRUE WHERE cliente_id = $1 AND NOT leida', [req.cliente.id]);
    else if (ids.length) await pool.query(`UPDATE notificaciones_cliente SET leida = TRUE WHERE cliente_id = $1 AND id = ANY($2::int[])`, [req.cliente.id, ids]);
    res.json({ ok: true });
}));

// ---------------------------------------------------------
// Configurar la verificación en dos pasos (la propia cuenta).
// Lo usan la tienda (/api/clientes/:id/2fa) y el panel (/api/admin/mi-2fa).
// Cambiar el método pide la contraseña.
// ---------------------------------------------------------
function rutasConfig2fa({ tipo, cuentaDe }) {
    const tabla = tipo === 'cliente' ? 'clientes' : 'usuarios';
    const colPass = tipo === 'cliente' ? 'password' : 'password_hash';
    const leer = async (req) => (await pool.query(`SELECT * FROM ${tabla} WHERE id = $1`, [cuentaDe(req)])).rows[0];
    const obligatoria = tipo === 'usuario' && DOSF.panelObligatorio;
    const evento = (req, c, detalle, severidad = 'info') => seg.registrarEvento(req, { tipo: 'segundo_factor', severidad, detalle, ...(tipo === 'cliente' ? { cliente_id: c.id } : { usuario_id: c.id }) });
    const aviso = (req, c, texto) => enviarCorreo(pool, {
        para: correoDe(tipo, c), tipo: 'seguridad', cliente_id: tipo === 'cliente' ? c.id : null,
        asunto: 'Cambió la verificación en dos pasos de tu cuenta de Kozmok',
        cuerpo: `Hola ${c.nombre}:\n\n${texto}\n\n- Fecha: ${new Date().toLocaleString('es-MX', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Mexico_City' })}\n`
            + `- Dispositivo: ${descripcionDispositivo(req.headers['user-agent'])}\n\nSi no fuiste tú, cambia tu contraseña de inmediato${tipo === 'usuario' ? ' y avisa a un administrador' : ''}.`,
    });
    // La contraseña confirma que quien cambia esto es el dueño de la cuenta.
    async function revisarPassword(req, res, c) {
        if (await seg.compararPassword(String(req.body.password || ''), c[colPass])) return true;
        const r = await seg.registrarFallo(req, { ambito: tipo, correo: seg.normalizarCorreo(correoDe(tipo, c)), motivo: 'credenciales' });
        if (r.bloqueo) respuestaBloqueo(res, { tipo: r.bloqueo.tipo, hasta: new Date(Date.now() + r.bloqueo.minutos * 60000) });
        else res.status(401).json({ message: 'La contraseña no es correcta' });
        return false;
    }
    const estado = (c) => ({
        metodo: c.dosf_metodo || (obligatoria ? 'correo' : null),
        elegido: c.dosf_metodo || null,
        obligatoria, puede_correo: correo_.configurado(),
        correo: dosf.enmascararCorreo(correoDe(tipo, c)),
        correo_verificado: tipo === 'cliente' ? !!c.correo_verificado : true,
        activado: c.dosf_activado,
    });
    return {
        estado: asyncRoute(async (req, res) => res.json(estado(await leer(req)))),
        // Paso 1 para la app: secreto nuevo (todavía sin activar) y su QR.
        appIniciar: asyncRoute(async (req, res) => {
            const c = await leer(req);
            if (!(await revisarPassword(req, res, c))) return;
            const secreto = dosf.generarSecreto();
            await pool.query(`UPDATE ${tabla} SET totp_pendiente = $2 WHERE id = $1`, [c.id, secreto]);
            res.json({ secreto, uri: dosf.uriApp({ secreto, cuenta: correoDe(tipo, c), emisor: tipo === 'cliente' ? 'Kozmok' : 'Kozmok Panel' }) });
        }),
        // Paso 2: el primer código de la app confirma que quedó bien dada de alta.
        appConfirmar: asyncRoute(async (req, res) => {
            const c = await leer(req);
            if (!c.totp_pendiente) return res.status(400).json({ message: 'Primero escanea el código QR' });
            const paso = dosf.verificarTOTP(c.totp_pendiente, req.body.codigo);
            if (paso === null) return res.status(400).json({ message: 'El código no coincide. Revisa que la hora de tu celular sea automática y escribe el código que se ve ahora.' });
            await pool.query(`UPDATE ${tabla} SET totp_secreto = totp_pendiente, totp_pendiente = NULL, totp_ultimo_paso = $2,
                                  dosf_metodo = 'app', dosf_activado = CURRENT_TIMESTAMP WHERE id = $1`, [c.id, paso]);
            await evento(req, c, 'Activó la verificación en dos pasos con app autenticadora');
            await aviso(req, c, 'Activaste la verificación en dos pasos con una app autenticadora. Al entrar te pediremos el código que muestra la app.');
            res.json({ message: 'Listo: al entrar te pediremos el código de tu app', ...estado({ ...c, dosf_metodo: 'app', dosf_activado: new Date() }) });
        }),
        usarCorreo: asyncRoute(async (req, res) => {
            const c = await leer(req);
            if (!correo_.configurado()) return res.status(503).json({ message: 'Por ahora no se pueden mandar códigos por correo' });
            if (tipo === 'cliente' && !c.correo_verificado) return res.status(400).json({ message: 'Primero confirma tu correo para recibir ahí los códigos' });
            if (!(await revisarPassword(req, res, c))) return;
            await pool.query(`UPDATE ${tabla} SET dosf_metodo = 'correo', totp_secreto = NULL, totp_pendiente = NULL, totp_ultimo_paso = NULL,
                                  dosf_activado = CURRENT_TIMESTAMP WHERE id = $1`, [c.id]);
            await evento(req, c, 'Activó la verificación en dos pasos por correo');
            await aviso(req, c, 'Activaste la verificación en dos pasos por correo. Al entrar te mandaremos un código a este correo.');
            res.json({ message: 'Listo: al entrar te mandaremos un código a tu correo', ...estado({ ...c, dosf_metodo: 'correo', dosf_activado: new Date() }) });
        }),
        desactivar: asyncRoute(async (req, res) => {
            const c = await leer(req);
            if (obligatoria) return res.status(400).json({ message: 'En el panel la verificación en dos pasos es obligatoria. Puedes cambiar entre correo y app.' });
            if (!(await revisarPassword(req, res, c))) return;
            await pool.query(`UPDATE ${tabla} SET dosf_metodo = NULL, totp_secreto = NULL, totp_pendiente = NULL, totp_ultimo_paso = NULL, dosf_activado = NULL WHERE id = $1`, [c.id]);
            await evento(req, c, 'Desactivó la verificación en dos pasos', 'baja');
            await aviso(req, c, 'Desactivaste la verificación en dos pasos. Desde ahora basta tu contraseña para entrar.');
            res.json({ message: 'Verificación en dos pasos desactivada', ...estado({ ...c, dosf_metodo: null, dosf_activado: null }) });
        }),
    };
}
const cfg2faCliente = rutasConfig2fa({ tipo: 'cliente', cuentaDe: (req) => Number(req.params.id) });
app.get('/api/clientes/:id/2fa', cfg2faCliente.estado);
app.post('/api/clientes/:id/2fa/app', limiteAuth, cfg2faCliente.appIniciar);
app.post('/api/clientes/:id/2fa/app/confirmar', limiteAuth, cfg2faCliente.appConfirmar);
app.post('/api/clientes/:id/2fa/correo', limiteAuth, cfg2faCliente.usarCorreo);
app.post('/api/clientes/:id/2fa/desactivar', limiteAuth, cfg2faCliente.desactivar);


app.get('/api/clientes/:id', asyncRoute(async (req, res) => {
    const result = await pool.query(
        `SELECT id, nombre, correo, telefono, empresa, direccion, ciudad, estado, codigo_postal,
                etapa_crm, preferencias, puntos, codigo_socio, fecha_registro, correo_verificado, password_debil
         FROM clientes WHERE id = $1`,
        [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ message: 'Cliente no encontrado' });

    const cliente = result.rows[0];
    // Backfill: cuentas creadas antes de existir el código de socio.
    if (!cliente.codigo_socio) {
        for (let i = 0; i < 5; i++) {
            const cs = generarCodigoSocio();
            try {
                await pool.query('UPDATE clientes SET codigo_socio = $1 WHERE id = $2', [cs, cliente.id]);
                cliente.codigo_socio = cs;
                break;
            } catch (e) { /* choque de único: reintenta */ }
        }
    }
    res.json(cliente);
}));

// Estado del Club (puntos, nivel, progreso, historial)
app.get('/api/clientes/:id/recompensas', asyncRoute(async (req, res) => {
    const estado = await estadoRecompensas(req.params.id);
    if (!estado) return res.status(404).json({ message: 'Cliente no encontrado' });
    const mov = await pool.query(
        `SELECT tipo, puntos, motivo, fecha FROM movimientos_puntos
         WHERE cliente_id = $1 ORDER BY fecha DESC LIMIT 50`,
        [req.params.id]
    );
    res.json({ ...estado, movimientos: mov.rows });
}));

app.put('/api/clientes/:id', asyncRoute(async (req, res) => {
    const { nombre, telefono, empresa, direccion, ciudad, estado, codigo_postal } = req.body;
    if (nombre !== undefined && nombre !== null && !seg.nombreValido(nombre)) return res.status(400).json({ message: 'Escribe tu nombre solo con letras (2 a 150 caracteres)' });
    if (!seg.telefonoValido(telefono)) return res.status(400).json({ message: 'El teléfono no es válido' });
    const result = await pool.query(
        `UPDATE clientes SET
            nombre        = COALESCE($1, nombre),
            telefono      = COALESCE($2, telefono),
            empresa       = COALESCE($3, empresa),
            direccion     = COALESCE($4, direccion),
            ciudad        = COALESCE($5, ciudad),
            estado        = COALESCE($6, estado),
            codigo_postal = COALESCE($7, codigo_postal)
         WHERE id = $8
         RETURNING id, nombre, correo, telefono, empresa, direccion, ciudad, estado, codigo_postal, etapa_crm`,
        [nombre, telefono, empresa, direccion, ciudad, estado, codigo_postal, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ message: 'Cliente no encontrado' });
    res.json({ message: 'Datos actualizados', cliente: result.rows[0] });
}));

// Cambiar contraseña (verifica la actual). La nueva debe cumplir la
// política; al cambiarla se cierran las sesiones de otros dispositivos.
app.put('/api/clientes/:id/password', limiteAuth, asyncRoute(async (req, res) => {
    const actual = String(req.body.actual || '');
    const nueva = String(req.body.nueva || '');
    if (!actual || !nueva) return res.status(400).json({ message: 'Contraseña actual y nueva son requeridas' });

    const result = await pool.query('SELECT nombre, correo, password FROM clientes WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ message: 'Cliente no encontrado' });
    const c = result.rows[0];

    const err = seg.validarPassword(nueva, { correo: c.correo, nombre: c.nombre });
    if (err) return res.status(400).json({ message: err });
    const valido = await seg.compararPassword(actual, c.password);
    if (!valido) {
        // Adivinar la contraseña actual también cuenta como fuerza bruta.
        const r = await seg.registrarFallo(req, { ambito: 'cliente', correo: seg.normalizarCorreo(c.correo) });
        return res.status(400).json({ message: 'La contraseña actual no es correcta.' + (r.restantes <= 3 ? ` Te quedan ${r.restantes} intento(s).` : '') });
    }
    if (await seg.compararPassword(nueva, c.password)) return res.status(400).json({ message: 'La nueva contraseña debe ser distinta de la actual' });

    await pool.query('UPDATE clientes SET password = $1, password_debil = FALSE WHERE id = $2', [await seg.hashPassword(nueva), req.params.id]);
    const cerradas = await seg.revocarSesionesDe('cliente', req.cliente.id, 'cambio de contraseña', req.sesion.id);
    await seg.registrarEvento(req, { tipo: 'cambio_password', severidad: 'info', cliente_id: req.cliente.id, detalle: `Cambio de contraseña; ${cerradas} sesión(es) cerradas` });
    await enviarCorreo(pool, { para: c.correo, tipo: 'seguridad', cliente_id: req.cliente.id, asunto: 'Tu contraseña cambió',
        cuerpo: `Hola ${c.nombre}:\n\nLa contraseña de tu cuenta Kozmok se cambió${cerradas ? ` y cerramos ${cerradas} sesión(es) en otros dispositivos` : ''}.\n\n`
            + `- Fecha: ${new Date().toLocaleString('es-MX', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Mexico_City' })}\n`
            + `- Dispositivo: ${descripcionDispositivo(req.headers['user-agent'])}\n\n`
            + `Si no fuiste tú, recupera tu contraseña de inmediato desde "¿Olvidaste tu contraseña?" y escríbenos.`,
        boton: { texto: 'Recuperar mi contraseña', url: `${urlPublica(req)}/recuperar.html` } });
    res.json({ message: cerradas ? `Contraseña actualizada. Cerramos ${cerradas} sesión(es) en otros dispositivos.` : 'Contraseña actualizada', sesiones_cerradas: cerradas });
}));

// Preferencias de la cuenta (notificaciones, boletín, etc.)
app.put('/api/clientes/:id/preferencias', asyncRoute(async (req, res) => {
    const prefs = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await pool.query(
        `UPDATE clientes SET preferencias = $1::jsonb WHERE id = $2 RETURNING preferencias`,
        [JSON.stringify(prefs), req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ message: 'Cliente no encontrado' });
    res.json({ message: 'Preferencias guardadas', preferencias: result.rows[0].preferencias });
}));

// =========================================================
// TICKETS DE SOPORTE (cliente)
// =========================================================
app.get('/api/clientes/:id/tickets', asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT ${TICKET_PUBLICO}, (SELECT COUNT(*) FROM ticket_mensajes m WHERE m.ticket_id = t.id) AS mensajes, p.numero_orden
         FROM tickets t LEFT JOIN pedidos p ON p.id = t.pedido_id WHERE t.cliente_id = $1 ORDER BY t.fecha_actualizacion DESC`,
        [req.params.id]
    );
    res.json(r.rows);
}));

// Crea un ticket (folio TK-xxxx), su primer mensaje y la interacción CRM.
// Prioridad automática de los tickets que abre el cliente (el cliente no la
// elige; el equipo puede cambiarla después en el panel).
//   alta : un pedido o el acceso a la cuenta, o el texto habla de cobros
//          dobles, cargos no reconocidos, fraude o cuenta robada
//   media: garantía, devolución, facturación
//   baja : otros temas
const CATEGORIAS_TICKET = ['pedido', 'garantia', 'devolucion', 'facturacion', 'cupon', 'cuenta', 'general'];
const PRIORIDAD_POR_CATEGORIA = { pedido: 'alta', cuenta: 'alta', garantia: 'media', devolucion: 'media', facturacion: 'media', cupon: 'media', general: 'baja' };

// Fotos de un mensaje de ticket (evidencia de un producto dañado, una
// captura de pantalla…): mismas reglas que las de garantías (hasta 3, JPG,
// PNG o WebP de hasta 1.5 MB, ya reducidas en el navegador).
async function guardarFotosTicket(db, ticketId, mensajeId, fotos) {
    for (const f of fotos) {
        await db.query('INSERT INTO ticket_adjuntos (ticket_id, mensaje_id, nombre, tipo, datos, tamano) VALUES ($1,$2,$3,$4,$5,$6)',
            [ticketId, mensajeId, f.nombre, f.tipo, f.datos, f.tamano]);
    }
}
// Hilo de un ticket con la lista de fotos de cada mensaje (sin los datos).
async function hiloTicket(ticketId) {
    const msgs = await pool.query(
        `SELECT m.*, u.nombre AS usuario_nombre FROM ticket_mensajes m LEFT JOIN usuarios u ON m.usuario_id = u.id
         WHERE m.ticket_id = $1 ORDER BY m.fecha ASC, m.id ASC`, [ticketId]);
    const adj = await pool.query('SELECT id, mensaje_id, nombre, tipo, tamano FROM ticket_adjuntos WHERE ticket_id = $1 ORDER BY id', [ticketId]);
    return msgs.rows.map((m) => ({ ...m, fotos: adj.rows.filter((a) => a.mensaje_id === m.id) }));
}
function enviarFoto(res, f) {
    if (!f) return res.status(404).end();
    res.set({ 'Content-Type': f.tipo, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' });
    res.send(Buffer.from(f.datos, 'base64'));
}
const TICKET_URGENTE = /(cobr\w*\s+(doble|dos\s+veces)|doble\s+cobro|cargo\s+no\s+reconocido|no\s+reconozco|fraude|estafa|hacke|robar\w*|me\s+robaron|suplant)/i;
function prioridadAutomatica(categoria, texto) {
    if (TICKET_URGENTE.test(String(texto || ''))) return 'alta';
    return PRIORIDAD_POR_CATEGORIA[categoria] || 'baja';
}

const Sensible = require('./public/js/datos-sensibles.js');

// Navegador y dispositivo a partir del User-Agent (lo manda el navegador
// solo; nadie lo escribe). De la rama de Gael (soporte-ti.js).
function navegadorDeTicket(ua) {
    const s = String(ua || '');
    if (!s) return { navegador: null, dispositivo: null };
    const v = (re) => { const m = s.match(re); return m ? m[1].split('.')[0] : ''; };
    let navegador = 'Otro';
    if (/Edg\//.test(s)) navegador = `Edge ${v(/Edg\/([\d.]+)/)}`;
    else if (/OPR\//.test(s)) navegador = `Opera ${v(/OPR\/([\d.]+)/)}`;
    else if (/SamsungBrowser\//.test(s)) navegador = `Samsung Internet ${v(/SamsungBrowser\/([\d.]+)/)}`;
    else if (/Firefox\//.test(s)) navegador = `Firefox ${v(/Firefox\/([\d.]+)/)}`;
    else if (/Chrome\//.test(s)) navegador = `Chrome ${v(/Chrome\/([\d.]+)/)}`;
    else if (/Safari\//.test(s) && /Version\//.test(s)) navegador = `Safari ${v(/Version\/([\d.]+)/)}`;
    let so = 'otro sistema';
    if (/Windows NT/.test(s)) so = 'Windows';
    else if (/Android/.test(s)) so = 'Android';
    else if (/iPhone|iPad|iPod/.test(s)) so = 'iOS';
    else if (/Mac OS X/.test(s)) so = 'macOS';
    else if (/Linux/.test(s)) so = 'Linux';
    const tipo = /iPad|Tablet/.test(s) ? 'Tableta' : /Mobi|Android|iPhone/.test(s) ? 'Celular' : 'Computadora';
    return { navegador: navegador.trim().slice(0, 80), dispositivo: `${tipo} · ${so}`.slice(0, 60) };
}

// Lo que el cliente puede ver de su ticket: nunca la prioridad interna ni a
// quién se asignó. (Rama de Gael, TICKET_PUBLICO.)
const TICKET_PUBLICO = `t.id, t.folio, t.cliente_id, t.asunto, t.categoria, t.estado, t.pedido_id, t.cupon_id,
    t.mensaje, t.respuesta, t.fecha_respuesta, t.fecha_creacion, t.fecha_actualizacion, t.ticket_origen_id, t.confirmacion, t.fecha_confirmacion, t.motivo_cierre, t.fecha_cierre,
    (SELECT o.folio FROM tickets o WHERE o.id = t.ticket_origen_id) AS origen_folio`;
const MSG_DATO_SENSIBLE = 'Por seguridad, nunca le pedimos al cliente contraseñas, el número completo de la tarjeta, el CVV, el NIP ni códigos de verificación. Reescribe la respuesta sin pedir esos datos.';

async function crearTicket(clienteId, { asunto, categoria, descripcion, prioridad, pedido_id, cupon_id }, { autor = 'cliente', usuarioId = null, fotos = [], ua = '' } = {}) {
    // Tarjetas completas, CVV, NIP o contraseñas escritas no se guardan.
    asunto = Sensible.enmascararSensible(asunto).texto;
    descripcion = Sensible.enmascararSensible(descripcion).texto;
    // El mismo ticket mandado dos veces (doble clic, la foto tardó en subir,
    // la red reintentó): se regresa el que ya se había creado.
    const repetido = (await pool.query(
        `SELECT * FROM tickets WHERE cliente_id = $1 AND asunto = $2 AND mensaje = $3
            AND fecha_creacion > CURRENT_TIMESTAMP - INTERVAL '10 minutes' ORDER BY id DESC LIMIT 1`,
        [clienteId, String(asunto).slice(0, 160), descripcion])).rows[0];
    if (repetido) return { ...repetido, repetido: true };
    categoria = CATEGORIAS_TICKET.includes(categoria) ? categoria : 'general';
    // El cliente no decide la prioridad: se calcula según el caso.
    if (autor !== 'equipo') prioridad = prioridadAutomatica(categoria, `${asunto} ${descripcion}`);
    // Solo se liga un pedido que sea de este cliente.
    if (pedido_id) {
        const p = await pool.query('SELECT id FROM pedidos WHERE id = $1 AND cliente_id = $2', [Number(pedido_id) || 0, clienteId]);
        pedido_id = p.rows[0] ? p.rows[0].id : null;
    }
    // Y solo un cupón de este cliente.
    if (cupon_id) {
        const c = await pool.query('SELECT id FROM cupones WHERE id = $1 AND cliente_id = $2', [Number(cupon_id) || 0, clienteId]);
        cupon_id = c.rows[0] ? c.rows[0].id : null;
    }
    const ins = await pool.query(
        `INSERT INTO tickets (folio, cliente_id, asunto, categoria, prioridad, pedido_id, mensaje, cupon_id, navegador, dispositivo)
         VALUES ('TMP-' || substr(gen_random_uuid()::text, 1, 12), $1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [clienteId, String(asunto).slice(0, 160), categoria,
            ['baja', 'media', 'alta'].includes(prioridad) ? prioridad : 'media', pedido_id || null, descripcion, cupon_id || null,
            ...(autor === 'equipo' ? [null, null] : Object.values(navegadorDeTicket(ua)))]
    );
    const t = await pool.query(
        "UPDATE tickets SET folio = 'TK-' || (1000 + id) WHERE id = $1 RETURNING *",
        [ins.rows[0].id]
    );
    const folio = t.rows[0].folio;
    const m1 = await pool.query(
        `INSERT INTO ticket_mensajes (ticket_id, autor, usuario_id, mensaje) VALUES ($1, $2, $3, $4) RETURNING id`,
        [t.rows[0].id, autor === 'equipo' ? 'equipo' : 'cliente', autor === 'equipo' ? usuarioId : null, descripcion]
    );
    await guardarFotosTicket(pool, t.rows[0].id, m1.rows[0].id, fotos);
    // También queda como interacción CRM
    await pool.query(
        `INSERT INTO interacciones (cliente_id, usuario_id, tipo, descripcion, origen) VALUES ($1, $2, 'soporte', $3, $4)`,
        [clienteId, autor === 'equipo' ? usuarioId : null,
            autor === 'equipo' ? `Abrió el ticket ${folio} para el cliente: ${asunto}` : `El cliente abrió el ticket ${folio}: ${asunto}`,
            autor === 'equipo' ? 'equipo' : 'cliente']
    );
    return t.rows[0];
}

// Respuesta del equipo: va al hilo y queda como "respuesta" del ticket.
// Si estaba abierto pasa a En proceso (o al estado que se indique).
// Correo al cliente: Soporte le respondió o resolvió su ticket. (Rama de Gael.)
async function avisarClienteTicket(ticketId, { texto = '', fotos = 0, resuelto = false } = {}) {
    const t = (await pool.query(
        `SELECT t.id, t.folio, t.asunto, t.estado, t.cliente_id, c.nombre, c.correo FROM tickets t JOIN clientes c ON c.id = t.cliente_id WHERE t.id = $1`,
        [ticketId])).rows[0];
    if (!t || !t.correo) return;
    const EST = { abierto: 'Abierto', en_proceso: 'En proceso', resuelto: 'Resuelto', cerrado: 'Cerrado' };
    const cuerpo = resuelto
        ? `Hola ${String(t.nombre).split(' ')[0]}:\n\nMarcamos como resuelto tu ticket ${t.folio} ("${t.asunto}").\n\nSi el problema sigue, abre un ticket nuevo desde tu cuenta y menciona este folio.`
        : `Hola ${String(t.nombre).split(' ')[0]}:\n\n${texto || 'Te enviamos fotos en tu ticket.'}${fotos ? `\n\n(Incluye ${fotos} foto${fotos === 1 ? '' : 's'}: velas en tu cuenta.)` : ''}\n\nEstado de tu ticket: ${EST[t.estado] || t.estado}.`;
    await enviarCorreo(pool, {
        para: t.correo, tipo: 'soporte', cliente_id: t.cliente_id,
        asunto: resuelto ? `Resolvimos tu ticket ${t.folio}` : `Soporte Kozmok respondió tu ticket ${t.folio}`,
        cuerpo: cuerpo + '\n\nRecuerda: nunca te pediremos tu contraseña, el número completo de tu tarjeta ni códigos de verificación.',
        boton: { texto: 'Ver mi ticket', url: `${urlBase(null)}/soporte.html?ticket=${t.id}` },
    }).catch((e) => console.error('Correo de soporte:', e.message));
}

async function responderTicket(ticketId, usuarioId, mensaje, estado, fotos = []) {
    const t = await pool.query('SELECT id FROM tickets WHERE id = $1', [ticketId]);
    if (t.rows.length === 0) return false;
    mensaje = Sensible.enmascararSensible(mensaje).texto;
    const m = await pool.query(
        `INSERT INTO ticket_mensajes (ticket_id, autor, usuario_id, mensaje) VALUES ($1, 'equipo', $2, $3) RETURNING id`,
        [ticketId, usuarioId, mensaje]
    );
    await guardarFotosTicket(pool, ticketId, m.rows[0].id, fotos);
    const est = ['abierto', 'en_proceso', 'resuelto', 'cerrado'].includes(estado) ? estado : null;
    // Si se cierra al responder, la respuesta misma es el motivo del cierre.
    await pool.query(
        `UPDATE tickets SET fecha_actualizacion = CURRENT_TIMESTAMP, respuesta = $2, fecha_respuesta = CURRENT_TIMESTAMP,
             motivo_cierre = CASE WHEN $3 = 'cerrado' AND estado <> 'cerrado' THEN LEFT($2, 1000) ELSE motivo_cierre END,
             fecha_cierre  = CASE WHEN $3 = 'cerrado' AND estado <> 'cerrado' THEN CURRENT_TIMESTAMP ELSE fecha_cierre END,
             cerrado_por   = CASE WHEN $3 = 'cerrado' AND estado <> 'cerrado' THEN $4 ELSE cerrado_por END,
             estado = COALESCE($3, CASE WHEN estado = 'abierto' THEN 'en_proceso' ELSE estado END) WHERE id = $1`,
        [ticketId, mensaje, est, usuarioId]
    );
    avisarClienteTicket(ticketId, { texto: mensaje, fotos: fotos.length });
    return true;
}

app.post('/api/clientes/:id/tickets', asyncRoute(async (req, res) => {
    const { asunto, descripcion } = req.body;
    if (!asunto || !descripcion) return res.status(400).json({ message: 'Asunto y descripción son requeridos' });
    let fotos;
    try { fotos = leerFotos(req.body.fotos); } catch (e) { return res.status(e.status || 400).json({ message: e.message }); }
    // Un seguimiento ya no se abre directo: se solicita (ver
    // /tickets/:ticketId/seguimiento) y Soporte lo aprueba o rechaza.
    if (req.body.seguimiento_de) return res.status(409).json({ message: 'Para dar seguimiento a un ticket, solicítalo desde ese ticket: Soporte lo revisa.' });
    // El pedido tiene que servir para la categoría (no una garantía de un
    // pedido cancelado).
    if (req.body.pedido_id) {
        const p = (await pool.query(`SELECT p.*, (SELECT id FROM facturas f WHERE f.pedido_id = p.id LIMIT 1) AS factura
                                     FROM pedidos p WHERE p.id = $1 AND p.cliente_id = $2`, [Number(req.body.pedido_id) || 0, req.params.id])).rows[0];
        const cat = req.body.categoria;
        if (p && !categoriasTicketDePedido(p).includes(cat)) {
            const por = { garantia: 'ya entregado', devolucion: `entregado en los últimos ${DEV.dias} días`, facturacion: 'pagado' }[cat];
            return res.status(400).json({ message: por ? `Para esta categoría elige un pedido ${por}.` : 'Ese pedido no aplica para esta categoría.' });
        }
    }
    const ticket = await crearTicket(req.params.id, req.body, { fotos, ua: req.headers['user-agent'] });
    res.status(ticket.repetido ? 200 : 201).json({ message: ticket.repetido ? 'Ya habías enviado este ticket' : 'Ticket creado',
        ticket: { id: ticket.id, folio: ticket.folio, estado: ticket.estado, repetido: !!ticket.repetido } });
}));

app.get('/api/clientes/:id/tickets/:ticketId', asyncRoute(async (req, res) => {
    const t = await pool.query(
        `SELECT ${TICKET_PUBLICO}, p.numero_orden, p.estado AS pedido_estado, cu.codigo AS cupon_codigo FROM tickets t LEFT JOIN pedidos p ON p.id = t.pedido_id
         LEFT JOIN cupones cu ON cu.id = t.cupon_id WHERE t.id = $1 AND t.cliente_id = $2`, [req.params.ticketId, req.params.id]);
    if (t.rows.length === 0) return res.status(404).json({ message: 'Ticket no encontrado' });
    res.json({ ...t.rows[0], mensajes: await hiloTicket(t.rows[0].id), seguimiento: await estadoSeguimiento(t.rows[0]) });
}));

// ---------------------------------------------------------
// "¿Quedó resuelto?" y solicitudes de seguimiento
// Un ticket resuelto pregunta al cliente si quedó. "Sí" lo cierra. "No"
// (o, ya cerrado, "¿Volvió a pasar?") pide un seguimiento: queda en el hilo
// y Soporte lo aprueba (se crea un ticket ligado que hereda todo) o lo
// rechaza con un motivo. Una solicitud pendiente a la vez y, tras
// SEG_MAX_RECHAZOS rechazos, ya no se puede pedir más en ese ticket.
// ---------------------------------------------------------
const SEG_MAX_RECHAZOS = 2;
// Motivos para cerrar un ticket (el panel los muestra en este orden).
const MOTIVOS_CIERRE = {
    resuelto: 'Se resolvió el problema',
    sin_respuesta: 'No tuvimos respuesta tuya en varios días',
    duplicado: 'Es el mismo caso que otro de tus tickets',
    no_corresponde: 'No es un tema que atienda Soporte',
    cliente: 'Nos avisaste que ya no necesitas ayuda',
    otro: 'Otro motivo',
};
async function estadoSeguimiento(t) {
    const [sol, abierto] = await Promise.all([
        pool.query(`SELECT s.id, s.estado, s.motivo, s.fecha, s.fecha_resuelta, s.ticket_nuevo_id, n.folio AS ticket_nuevo_folio
                    FROM seguimiento_solicitudes s LEFT JOIN tickets n ON n.id = s.ticket_nuevo_id
                    WHERE s.ticket_id = $1 ORDER BY s.id`, [t.id]),
        pool.query(`SELECT id, folio, estado FROM tickets WHERE ticket_origen_id = $1 AND estado IN ('abierto','en_proceso') ORDER BY id DESC LIMIT 1`, [t.id]),
    ]);
    const solicitudes = sol.rows;
    const pendiente = solicitudes.find((s) => s.estado === 'pendiente') || null;
    const rechazos = solicitudes.filter((s) => s.estado === 'rechazada').length;
    let puede = ['resuelto', 'cerrado'].includes(t.estado) && !pendiente && !abierto.rows[0] && rechazos < SEG_MAX_RECHAZOS;
    let razon = !['resuelto', 'cerrado'].includes(t.estado) ? 'El ticket sigue abierto: escribe ahí tu mensaje.'
        : pendiente ? 'Ya hay una solicitud de seguimiento en revisión.'
        : abierto.rows[0] ? `Ya hay un seguimiento abierto: ${abierto.rows[0].folio}.`
        : rechazos >= SEG_MAX_RECHAZOS ? `Se rechazaron ${rechazos} solicitudes de seguimiento de este ticket. Si es otro problema, abre un ticket nuevo.` : null;
    if (puede) razon = null;
    return { solicitudes, pendiente, rechazos, max_rechazos: SEG_MAX_RECHAZOS, seguimiento_abierto: abierto.rows[0] || null, puede_solicitar: puede, razon };
}

app.post('/api/clientes/:id/tickets/:ticketId/confirmar', asyncRoute(async (req, res) => {
    const t = (await pool.query('SELECT * FROM tickets WHERE id = $1 AND cliente_id = $2', [req.params.ticketId, req.params.id])).rows[0];
    if (!t) return res.status(404).json({ message: 'Ticket no encontrado' });
    if (t.estado !== 'resuelto') return res.status(409).json({ message: 'Solo se confirma un ticket marcado como resuelto.' });
    // "Sí, quedó resuelto": se cierra. ("No" se contesta pidiendo el seguimiento.)
    await pool.query(`UPDATE tickets SET estado = 'cerrado', confirmacion = 'resuelto', fecha_confirmacion = CURRENT_TIMESTAMP, fecha_actualizacion = CURRENT_TIMESTAMP,
                      motivo_cierre = 'Confirmaste que tu problema quedó resuelto.', fecha_cierre = CURRENT_TIMESTAMP, cerrado_por = NULL WHERE id = $1`, [t.id]);
    await pool.query(`INSERT INTO ticket_mensajes (ticket_id, autor, mensaje) VALUES ($1, 'cliente', 'Confirmé que mi problema quedó resuelto.')`, [t.id]);
    res.json({ message: '¡Gracias! Cerramos tu ticket.' });
}));

app.post('/api/clientes/:id/tickets/:ticketId/seguimiento', asyncRoute(async (req, res) => {
    let fotos;
    try { fotos = leerFotos(req.body.fotos); } catch (e) { return res.status(e.status || 400).json({ message: e.message }); }
    const t = (await pool.query('SELECT * FROM tickets WHERE id = $1 AND cliente_id = $2', [req.params.ticketId, req.params.id])).rows[0];
    if (!t) return res.status(404).json({ message: 'Ticket no encontrado' });
    const est = await estadoSeguimiento(t);
    if (!est.puede_solicitar) return res.status(409).json({ message: est.razon });
    const texto = Sensible.enmascararSensible(String(req.body.mensaje || '').trim().slice(0, 4000)).texto;
    if (texto.length < 15) return res.status(400).json({ message: 'Cuéntanos qué sigue pasando (al menos una o dos frases): Soporte lo revisa para abrir el seguimiento.' });
    const m = await pool.query(`INSERT INTO ticket_mensajes (ticket_id, autor, mensaje) VALUES ($1, 'cliente', $2) RETURNING id`,
        [t.id, `Solicitud de seguimiento: ${texto}`]);
    await guardarFotosTicket(pool, t.id, m.rows[0].id, fotos);
    await pool.query('INSERT INTO seguimiento_solicitudes (ticket_id, cliente_id, mensaje_id, mensaje) VALUES ($1,$2,$3,$4)', [t.id, t.cliente_id, m.rows[0].id, texto]);
    await pool.query(`UPDATE tickets SET fecha_actualizacion = CURRENT_TIMESTAMP,
                      confirmacion = CASE WHEN estado = 'resuelto' AND confirmacion IS NULL THEN 'no_resuelto' ELSE confirmacion END,
                      fecha_confirmacion = CASE WHEN estado = 'resuelto' AND confirmacion IS NULL THEN CURRENT_TIMESTAMP ELSE fecha_confirmacion END
                      WHERE id = $1`, [t.id]);
    res.status(201).json({ message: 'Enviamos tu solicitud. Soporte la revisa y te avisamos por correo.' });
}));
app.get('/api/clientes/:id/tickets/:ticketId/fotos/:fotoId', asyncRoute(async (req, res) => {
    enviarFoto(res, (await pool.query(
        `SELECT a.tipo, a.datos FROM ticket_adjuntos a JOIN tickets t ON t.id = a.ticket_id
         WHERE a.id = $1 AND t.id = $2 AND t.cliente_id = $3`, [Number(req.params.fotoId) || 0, req.params.ticketId, req.params.id])).rows[0]);
}));

app.post('/api/clientes/:id/tickets/:ticketId/mensajes', asyncRoute(async (req, res) => {
    let fotos;
    try { fotos = leerFotos(req.body.fotos); } catch (e) { return res.status(e.status || 400).json({ message: e.message }); }
    if (!req.body.mensaje && !fotos.length) return res.status(400).json({ message: 'Escribe un mensaje o agrega una foto' });
    const t = await pool.query('SELECT id, folio, estado FROM tickets WHERE id = $1 AND cliente_id = $2', [req.params.ticketId, req.params.id]);
    if (t.rows.length === 0) return res.status(404).json({ message: 'Ticket no encontrado' });
    // Un caso resuelto o cerrado ya no recibe mensajes del cliente ni se
    // reabre por su cuenta: solo el equipo lo reabre desde el panel. Si
    // necesita más ayuda, abre un ticket nuevo.
    if (['resuelto', 'cerrado'].includes(t.rows[0].estado)) {
        return res.status(409).json({ message: `El ticket ${t.rows[0].folio} ya está ${t.rows[0].estado}. Si necesitas más ayuda, abre un ticket nuevo.`, cerrado: true });
    }
    const texto = Sensible.enmascararSensible(String(req.body.mensaje || '').trim().slice(0, 4000)).texto;
    if (!texto && !fotos.length) return res.status(400).json({ message: 'Escribe un mensaje o agrega una foto' });

    const m = await pool.query(
        `INSERT INTO ticket_mensajes (ticket_id, autor, mensaje) VALUES ($1, 'cliente', $2) RETURNING id`,
        [req.params.ticketId, texto]
    );
    await guardarFotosTicket(pool, Number(req.params.ticketId), m.rows[0].id, fotos);
    await pool.query("UPDATE tickets SET fecha_actualizacion = CURRENT_TIMESTAMP WHERE id = $1", [req.params.ticketId]);
    res.status(201).json({ message: 'Mensaje enviado' });
}));

// =========================================================
// RESEÑAS DE PRODUCTO (cliente)
// =========================================================
app.get('/api/clientes/:id/resenas', asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT re.*, p.nombre AS producto_nombre, p.imagen_url
         FROM resenas re JOIN productos p ON re.producto_id = p.id
         WHERE re.cliente_id = $1 ORDER BY re.fecha DESC`,
        [req.params.id]
    );
    res.json(r.rows);
}));

app.post('/api/clientes/:id/resenas', asyncRoute(async (req, res) => {
    const { producto_id, calificacion, comentario } = req.body;
    const cal = Math.round(Number(calificacion));
    if (!producto_id || !(cal >= 1 && cal <= 5)) {
        return res.status(400).json({ message: 'Producto y calificación (1 a 5) son requeridos' });
    }
    if (!(await clienteRecibioProducto(req.params.id, producto_id))) {
        return res.status(403).json({ message: 'Podrás reseñar este producto cuando recibas tu compra' });
    }
    const r = await pool.query(
        `INSERT INTO resenas (cliente_id, producto_id, calificacion, comentario)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (cliente_id, producto_id)
         DO UPDATE SET calificacion = EXCLUDED.calificacion, comentario = EXCLUDED.comentario, fecha = CURRENT_TIMESTAMP
         RETURNING *`,
        [req.params.id, producto_id, cal, (comentario || '').slice(0, 800)]
    );
    res.status(201).json({ message: 'Reseña guardada', resena: r.rows[0] });
}));

app.delete('/api/clientes/:id/resenas/:productoId', asyncRoute(async (req, res) => {
    await pool.query('DELETE FROM resenas WHERE cliente_id = $1 AND producto_id = $2', [req.params.id, req.params.productoId]);
    res.json({ message: 'Reseña eliminada' });
}));

// =========================================================
// DIRECCIONES DEL CLIENTE
// =========================================================

// "Av. Juárez No. 102 int. 4" → { calle, numero: '102', interior: 'Interior 4' }.
// "No." solo como palabra aparte: en "Moreno 12" es parte de la calle.
function separarCalle(texto) {
    const t = String(texto || '').trim();
    const m = t.match(/^(.*?)(?:\s*#|\s+(?:no|núm|num)\b\.?)?\s*(\d+[A-Za-z]?(?:\s*(?:int\.?|interior)\s*\S+)?)$/i);
    if (!m || !m[1]) return { calle: t, numero: '', interior: '' };
    const [ext, ...int] = m[2].trim().split(/\s+(?=int)/i);
    return { calle: m[1].trim(), numero: ext, interior: int.join(' ').replace(/^int\.?\s*|^interior\s*/i, 'Interior ') };
}
const lineaCalle = (d) => [[d.calle, d.numero].filter(Boolean).join(' '), d.colonia].filter(Boolean).join(', ');
// Cada dirección dice qué le falta para poder generar su guía de envío (el
// nombre y el teléfono, si no los trae, son los de la cuenta).
const destinoDeDireccion = (d, c) => ({ nombre: d.destinatario || (c && c.nombre), telefono: d.telefono || (c && c.telefono), calle: d.calle, numero: d.numero,
    colonia: d.colonia, ciudad: d.ciudad, estado: d.estado, cp: d.codigo_postal });
const conFaltantes = (d, c) => ({ ...d, estado_codigo: envia.codigoEstado(d.estado), faltan: envia.faltaDestino(destinoDeDireccion(d, c)) });
// Datos de una dirección que se guarda: recortados y con el nombre del estado.
function leerDireccion(b = {}) {
    const max = { alias: 50, destinatario: 80, calle: 120, numero: 20, colonia: 100, ciudad: 80, estado: 100, codigo_postal: 5, telefono: 15, referencias: 120 };
    const d = {};
    for (const [k, n] of Object.entries(max)) if (b[k] != null) d[k] = String(b[k]).trim().slice(0, n);
    if (d.estado) { const e = envia.ESTADOS.find((x) => x.codigo === envia.codigoEstado(d.estado)); if (e) d.estado = e.nombre; }
    return d;
}

app.get('/api/clientes/:id/direcciones', asyncRoute(async (req, res) => {
    const result = await pool.query(
        'SELECT * FROM direcciones WHERE cliente_id = $1 ORDER BY predeterminada DESC, id ASC',
        [req.params.id]
    );
    const c = (await pool.query('SELECT nombre, telefono FROM clientes WHERE id = $1', [req.params.id])).rows[0];
    res.json(result.rows.map((d) => conFaltantes(d, c)));
}));

app.post('/api/clientes/:id/direcciones', asyncRoute(async (req, res) => {
    const { alias, destinatario, calle, numero, colonia, ciudad, estado, codigo_postal, telefono, referencias } = leerDireccion(req.body);
    const predeterminada = !!req.body.predeterminada;
    const cuenta = (await pool.query('SELECT nombre, telefono FROM clientes WHERE id = $1', [req.params.id])).rows[0];
    const falta = envia.faltaDestino(destinoDeDireccion({ destinatario, telefono, calle, numero, colonia, ciudad, estado, codigo_postal }, cuenta));
    if (falta.length) return res.status(400).json({ message: `Falta ${falta.map((x) => x.texto).join(', ')}`, faltan: falta });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        if (predeterminada) {
            await client.query('UPDATE direcciones SET predeterminada = false WHERE cliente_id = $1', [req.params.id]);
        }
        const count = await client.query('SELECT COUNT(*)::int AS n FROM direcciones WHERE cliente_id = $1', [req.params.id]);
        const esPrimera = count.rows[0].n === 0;
        const result = await client.query(
            `INSERT INTO direcciones (cliente_id, alias, destinatario, calle, ciudad, estado, codigo_postal, telefono, referencias, predeterminada, numero, colonia)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
            [req.params.id, alias || null, destinatario || null, calle, ciudad || null, estado || null,
                codigo_postal || null, telefono || null, referencias || null, predeterminada || esPrimera, numero, colonia]
        );
        await client.query('COMMIT');
        res.status(201).json({ message: 'Dirección guardada', direccion: result.rows[0] });
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}));

app.put('/api/clientes/:id/direcciones/:dirId', asyncRoute(async (req, res) => {
    const { alias, destinatario, calle, numero, colonia, ciudad, estado, codigo_postal, telefono, referencias } = leerDireccion(req.body);
    const predeterminada = req.body.predeterminada == null ? null : !!req.body.predeterminada;
    // Al editar, la dirección queda completa; marcarla como predeterminada no lo exige.
    if ([calle, numero, colonia, ciudad, estado, codigo_postal, telefono, destinatario].some((v) => v !== undefined)) {
        const antes = (await pool.query('SELECT * FROM direcciones WHERE id = $1 AND cliente_id = $2', [req.params.dirId, req.params.id])).rows[0];
        if (!antes) return res.status(404).json({ message: 'Dirección no encontrada' });
        const cuenta = (await pool.query('SELECT nombre, telefono FROM clientes WHERE id = $1', [req.params.id])).rows[0];
        const falta = envia.faltaDestino(destinoDeDireccion({ ...antes, ...leerDireccion(req.body) }, cuenta));
        if (falta.length) return res.status(400).json({ message: `Falta ${falta.map((x) => x.texto).join(', ')}`, faltan: falta });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        if (predeterminada) {
            await client.query('UPDATE direcciones SET predeterminada = false WHERE cliente_id = $1', [req.params.id]);
        }
        const result = await client.query(
            `UPDATE direcciones SET
                alias = COALESCE($1, alias), destinatario = COALESCE($2, destinatario),
                calle = COALESCE($3, calle), ciudad = COALESCE($4, ciudad),
                estado = COALESCE($5, estado), codigo_postal = COALESCE($6, codigo_postal),
                telefono = COALESCE($7, telefono), referencias = COALESCE($8, referencias),
                predeterminada = COALESCE($9, predeterminada), numero = COALESCE($12, numero), colonia = COALESCE($13, colonia)
             WHERE id = $10 AND cliente_id = $11 RETURNING *`,
            [alias, destinatario, calle, ciudad, estado, codigo_postal, telefono, referencias,
                predeterminada, req.params.dirId, req.params.id, numero, colonia]
        );
        if (result.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Dirección no encontrada' }); }
        await client.query('COMMIT');
        const c = (await pool.query('SELECT nombre, telefono FROM clientes WHERE id = $1', [req.params.id])).rows[0];
        res.json({ message: 'Dirección actualizada', direccion: conFaltantes(result.rows[0], c) });
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}));

app.delete('/api/clientes/:id/direcciones/:dirId', asyncRoute(async (req, res) => {
    await pool.query('DELETE FROM direcciones WHERE id = $1 AND cliente_id = $2', [req.params.dirId, req.params.id]);
    res.json({ message: 'Dirección eliminada' });
}));

// El cliente avisa que ya realizó el pago de un pedido SPEI / en tienda.
// Solo deja una marca para que el equipo lo verifique; no confirma el pago.
app.post('/api/clientes/:id/pedidos/:pedidoId/reportar-pago', asyncRoute(async (req, res) => {
    const r = await pool.query(
        `UPDATE pedidos SET pago_reportado = true
         WHERE id = $1 AND cliente_id = $2 AND pago_estado = 'pendiente'
         RETURNING id, pago_reportado, numero_orden, total, metodo_tipo,
                   (SELECT nombre FROM clientes WHERE id = pedidos.cliente_id) AS cliente_nombre`,
        [req.params.pedidoId, req.params.id]
    );
    if (r.rows.length === 0) return res.status(400).json({ message: 'No hay un pago pendiente para reportar en este pedido' });
    const pr = r.rows[0];
    notif.crear([{ categoria: 'pagos', titulo: `Pago por confirmar: ${pr.numero_orden}`,
        cuerpo: `${pr.cliente_nombre || 'El cliente'} avisa que ya pagó ${'$' + Number(pr.total).toLocaleString('es-MX')}${pr.metodo_tipo ? ` (${pr.metodo_tipo})` : ''}`,
        urls: [['pagos', '/admin/pagos.html'], ['pedidos', `/admin/pedidos.html?open=${pr.id}`], ['ordenes-erp', `/admin/ordenes-erp.html?open=${pr.id}`]] }])
        .catch((e) => console.error('Notificación de pago:', e.message));
    res.json({ message: 'Gracias, verificaremos tu pago y confirmaremos el pedido.' });
}));

// =========================================================
// GARANTÍAS EXTENDIDAS DEL CLIENTE
// =========================================================
const RECLAMO_ESTADOS = ['recibido', 'diagnostico', 'reparacion', 'reemplazo', 'listo', 'cerrado', 'rechazado'];
const RECLAMO_ABIERTOS = ['recibido', 'diagnostico', 'reparacion', 'reemplazo', 'listo'];
const SQL_ABIERTOS = `('recibido','diagnostico','reparacion','reemplazo','listo')`;   // para usar dentro de SQL
const RECLAMO_TXT = { recibido: 'Recibido', diagnostico: 'En diagnóstico', reparacion: 'En reparación', reemplazo: 'Reemplazo en proceso',
    listo: 'Listo para entregar', cerrado: 'Cerrado', rechazado: 'No procede' };
const RESOLUCION_TXT = { reparacion: 'Reparación', reemplazo: 'Reemplazo del equipo', reembolso: 'Reembolso', sin_falla: 'Sin falla encontrada', no_cubierto: 'No lo cubre la garantía' };
const garantiaVigente = (g) => g.estado === 'activa' && new Date(g.vence) >= new Date(new Date().toDateString());

// Fotos de un reclamo: data URL de imagen (JPEG/PNG/WebP) que manda el
// navegador ya reducida. Se revisa el tipo real por sus primeros bytes.
const ADJ = { max: 3, maxBytes: 1.5 * 1024 * 1024 };
function leerFotos(lista) {
    const fotos = [];
    for (const f of (Array.isArray(lista) ? lista : []).slice(0, ADJ.max)) {
        const m = /^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(f && f.datos || ''));
        if (!m) throw Object.assign(new Error('Solo se aceptan fotos JPG, PNG o WebP'), { status: 400 });
        const buf = Buffer.from(m[3], 'base64');
        if (buf.length > ADJ.maxBytes) throw Object.assign(new Error('Cada foto puede pesar hasta 1.5 MB'), { status: 400 });
        const firma = buf.subarray(0, 12);
        const ok = (m[2] === 'jpeg' && firma[0] === 0xFF && firma[1] === 0xD8)
            || (m[2] === 'png' && firma.subarray(1, 4).toString() === 'PNG')
            || (m[2] === 'webp' && firma.subarray(8, 12).toString() === 'WEBP');
        if (!ok) throw Object.assign(new Error('Una de las fotos no es una imagen válida'), { status: 400 });
        fotos.push({ nombre: String(f.nombre || 'foto').replace(/[^\w.\- ]/g, '').slice(0, 80) || 'foto', tipo: m[1], datos: m[3], tamano: buf.length });
    }
    return fotos;
}
async function guardarMensajeReclamo(db, reclamoId, { autor, usuarioId = null, mensaje, interno = false, fotos = [] }) {
    const m = await db.query(
        `INSERT INTO reclamo_mensajes (reclamo_id, autor, usuario_id, mensaje, interno) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [reclamoId, autor, usuarioId, String(mensaje || '').slice(0, 4000), !!interno]);
    for (const f of fotos) {
        await db.query(`INSERT INTO reclamo_adjuntos (reclamo_id, mensaje_id, nombre, tipo, datos, tamano) VALUES ($1,$2,$3,$4,$5,$6)`,
            [reclamoId, m.rows[0].id, f.nombre, f.tipo, f.datos, f.tamano]);
    }
    await db.query('UPDATE reclamos_garantia SET fecha_actualizacion = CURRENT_TIMESTAMP WHERE id = $1', [reclamoId]);
    return m.rows[0].id;
}
// Hilo de un reclamo (sin las notas internas si lo ve el cliente).
async function hiloReclamo(reclamoId, { conInternos }) {
    const msgs = await pool.query(
        `SELECT m.id, m.autor, m.mensaje, m.interno, m.fecha, u.nombre AS usuario_nombre FROM reclamo_mensajes m
         LEFT JOIN usuarios u ON u.id = m.usuario_id WHERE m.reclamo_id = $1 ${conInternos ? '' : 'AND NOT m.interno'} ORDER BY m.fecha, m.id`, [reclamoId]);
    const adj = await pool.query('SELECT id, mensaje_id, nombre, tipo, tamano FROM reclamo_adjuntos WHERE reclamo_id = $1 ORDER BY id', [reclamoId]);
    return msgs.rows.map((m) => ({ ...m, fotos: adj.rows.filter((a) => a.mensaje_id === m.id) }));
}
async function avisarClienteReclamo(req, reclamoId, { asunto, texto }) {
    const r = (await pool.query(
        `SELECT r.folio, r.id, c.id AS cliente_id, c.nombre, c.correo, pr.nombre AS producto FROM reclamos_garantia r
         JOIN clientes c ON c.id = r.cliente_id JOIN garantias g ON g.id = r.garantia_id LEFT JOIN productos pr ON pr.id = g.producto_id
         WHERE r.id = $1`, [reclamoId])).rows[0];
    if (!r || !r.correo) return;
    const enlace = `${urlPublica(req)}/garantias.html?reclamo=${r.id}`;
    await enviarCorreo(pool, { para: r.correo, tipo: 'garantia', cliente_id: r.cliente_id,
        asunto: `${asunto} · ${r.folio}`,
        cuerpo: `Hola ${r.nombre}:\n\n${texto}\n\nProducto: ${r.producto || '—'}\nReclamo: ${r.folio}`,
        boton: { texto: 'Ver mi reclamo', url: enlace } });
}

app.get('/api/clientes/:id/garantias', asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT g.id, g.folio, g.codigo, g.plan, g.meses, g.costo, g.inicio, g.vence, g.estado,
                pr.id AS producto_id, pr.nombre AS producto, pr.imagen_url, ped.numero_orden
         FROM garantias g
         LEFT JOIN productos pr ON pr.id = g.producto_id
         LEFT JOIN pedidos ped ON ped.id = g.pedido_id
         WHERE g.cliente_id = $1 ORDER BY (g.estado = 'activa' AND g.vence >= CURRENT_DATE) DESC, g.vence DESC, g.id DESC`,
        [req.params.id]
    );
    const recl = await pool.query(
        `SELECT r.id, r.folio, r.garantia_id, r.estado, r.resolucion, r.fecha, r.fecha_actualizacion, r.fecha_cierre,
                (SELECT m.autor FROM reclamo_mensajes m WHERE m.reclamo_id = r.id AND NOT m.interno ORDER BY m.fecha DESC, m.id DESC LIMIT 1) AS ultimo_autor
         FROM reclamos_garantia r WHERE r.cliente_id = $1 ORDER BY r.fecha DESC`, [req.params.id]);
    res.json(r.rows.map((g) => ({
        ...g,
        incluida: Number(g.costo) === 0,
        vigente: garantiaVigente(g),
        dias_restantes: Math.max(0, Math.ceil((new Date(g.vence) - new Date(new Date().toDateString())) / 86400000)),
        reclamos: recl.rows.filter((x) => x.garantia_id === g.id),
    })));
}));

// Abrir un reclamo (una garantía vigente puede tener varios, pero solo uno abierto a la vez).
app.post('/api/clientes/:id/garantias/:garId/reclamo', asyncRoute(async (req, res) => {
    const descripcion = String(req.body.descripcion || '').trim();
    if (descripcion.length < 10) return res.status(400).json({ message: 'Describe con un poco más de detalle qué falla tiene el producto' });
    const g = (await pool.query('SELECT id, estado, vence, folio FROM garantias WHERE id = $1 AND cliente_id = $2', [req.params.garId, req.params.id])).rows[0];
    if (!g) return res.status(404).json({ message: 'Garantía no encontrada' });
    if (!garantiaVigente(g)) return res.status(400).json({ message: g.estado === 'activa' ? 'Esta garantía ya venció' : 'Esta garantía ya no está activa' });
    const abierto = await pool.query(`SELECT folio FROM reclamos_garantia WHERE garantia_id = $1 AND estado IN ${SQL_ABIERTOS}`, [g.id]);
    if (abierto.rows[0]) return res.status(400).json({ message: `Ya tienes el reclamo ${abierto.rows[0].folio} en curso para este producto` });
    let fotos;
    try { fotos = leerFotos(req.body.fotos); } catch (e) { return res.status(e.status || 400).json({ message: e.message }); }
    const client = await pool.connect();
    let rec;
    try {
        await client.query('BEGIN');
        rec = (await client.query(
            `INSERT INTO reclamos_garantia (folio, garantia_id, cliente_id, descripcion) VALUES ('RG-TMP', $1, $2, $3) RETURNING id`,
            [g.id, req.params.id, descripcion.slice(0, 4000)])).rows[0];
        await client.query(`UPDATE reclamos_garantia SET folio = 'RG-' || (1000 + id) WHERE id = $1`, [rec.id]);
        await guardarMensajeReclamo(client, rec.id, { autor: 'cliente', mensaje: descripcion, fotos });
        await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
    await avisarClienteReclamo(req, rec.id, { asunto: 'Recibimos tu reclamo de garantía',
        texto: 'Recibimos tu solicitud. El equipo la revisará y te escribirá por este medio con los siguientes pasos (cómo enviar o llevar el equipo).' });
    res.status(201).json({ message: 'Reclamo enviado. Te avisaremos por correo de cada avance.', id: rec.id });
}));

app.get('/api/clientes/:id/reclamos/:recId', asyncRoute(async (req, res) => {
    const r = (await pool.query(
        `SELECT r.*, g.folio AS garantia_folio, g.plan, g.vence, pr.nombre AS producto, ped.numero_orden
         FROM reclamos_garantia r JOIN garantias g ON g.id = r.garantia_id
         LEFT JOIN productos pr ON pr.id = g.producto_id LEFT JOIN pedidos ped ON ped.id = g.pedido_id
         WHERE r.id = $1 AND r.cliente_id = $2`, [req.params.recId, req.params.id])).rows[0];
    if (!r) return res.status(404).json({ message: 'Reclamo no encontrado' });
    delete r.asignado_a; delete r.cerrado_por;
    res.json({ ...r, abierto: RECLAMO_ABIERTOS.includes(r.estado), mensajes: await hiloReclamo(r.id, { conInternos: false }) });
}));

app.post('/api/clientes/:id/reclamos/:recId/mensajes', asyncRoute(async (req, res) => {
    const r = (await pool.query('SELECT id, folio, estado FROM reclamos_garantia WHERE id = $1 AND cliente_id = $2', [req.params.recId, req.params.id])).rows[0];
    if (!r) return res.status(404).json({ message: 'Reclamo no encontrado' });
    if (!RECLAMO_ABIERTOS.includes(r.estado)) return res.status(409).json({ message: `El reclamo ${r.folio} ya está cerrado. Si el producto vuelve a fallar, abre uno nuevo desde Mis garantías.` });
    const texto = String(req.body.mensaje || '').trim();
    let fotos;
    try { fotos = leerFotos(req.body.fotos); } catch (e) { return res.status(e.status || 400).json({ message: e.message }); }
    if (!texto && !fotos.length) return res.status(400).json({ message: 'Escribe un mensaje o agrega una foto' });
    await guardarMensajeReclamo(pool, r.id, { autor: 'cliente', mensaje: texto, fotos });
    res.status(201).json({ message: 'Mensaje enviado' });
}));

app.get('/api/clientes/:id/reclamos/:recId/fotos/:fotoId', asyncRoute(async (req, res) => {
    const f = (await pool.query(
        `SELECT a.tipo, a.datos FROM reclamo_adjuntos a JOIN reclamos_garantia r ON r.id = a.reclamo_id
         JOIN reclamo_mensajes m ON m.id = a.mensaje_id
         WHERE a.id = $1 AND r.id = $2 AND r.cliente_id = $3 AND NOT m.interno`, [req.params.fotoId, req.params.recId, req.params.id])).rows[0];
    if (!f) return res.status(404).end();
    res.set({ 'Content-Type': f.tipo, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' });
    res.send(Buffer.from(f.datos, 'base64'));
}));

// =========================================================
// MÉTODOS DE PAGO DEL CLIENTE
//   Solo se guarda marca + últimos 4 + expiración. El número
//   completo y el CVV nunca tocan la base de datos.
// =========================================================
app.get('/api/clientes/:id/metodos-pago', asyncRoute(async (req, res) => {
    const result = await pool.query(
        'SELECT id, tipo, marca, ultimos4, titular, expira_mes, expira_anio, predeterminada, fecha FROM metodos_pago WHERE cliente_id = $1 ORDER BY predeterminada DESC, id ASC',
        [req.params.id]
    );
    res.json(result.rows);
}));

app.post('/api/clientes/:id/metodos-pago', asyncRoute(async (req, res) => {
    // Kozmok ya no recibe números de tarjeta: los cobros con tarjeta se hacen
    // en la ventana de PayPal y los datos nunca pasan por este servidor.
    return res.status(410).json({ message: 'Ya no guardamos tarjetas: al pagar elige "PayPal o tarjeta" y captura tu tarjeta en la ventana segura de PayPal.' });
    // eslint-disable-next-line no-unreachable
    const { tipo = 'tarjeta', numero, titular, expira_mes, expira_anio, predeterminada } = req.body;
    let marca = null, ultimos4 = null, mes = null, anio = null;

    if (tipo === 'tarjeta') {
        const digits = String(numero || '').replace(/\D/g, '');
        if (digits.length < 13 || digits.length > 19) {
            return res.status(400).json({ message: 'El número de tarjeta no es válido' });
        }
        if (!titular) return res.status(400).json({ message: 'Falta el nombre del titular' });
        mes = Number(expira_mes); anio = Number(expira_anio);
        if (!(mes >= 1 && mes <= 12) || !(anio >= 2024 && anio <= 2100)) {
            return res.status(400).json({ message: 'La fecha de expiración no es válida' });
        }
        marca = marcaTarjeta(digits);
        ultimos4 = digits.slice(-4);
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const count = await client.query('SELECT COUNT(*)::int AS n FROM metodos_pago WHERE cliente_id = $1', [req.params.id]);
        const esPrimero = count.rows[0].n === 0;
        if (predeterminada || esPrimero) {
            await client.query('UPDATE metodos_pago SET predeterminada = false WHERE cliente_id = $1', [req.params.id]);
        }
        const result = await client.query(
            `INSERT INTO metodos_pago (cliente_id, tipo, marca, ultimos4, titular, expira_mes, expira_anio, predeterminada)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
            [req.params.id, tipo, marca, ultimos4, titular || null, mes, anio, predeterminada || esPrimero]
        );
        await client.query('COMMIT');
        res.status(201).json({ message: 'Método de pago guardado', metodo: result.rows[0] });
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}));

app.put('/api/clientes/:id/metodos-pago/:mpId', asyncRoute(async (req, res) => {
    const { titular, predeterminada } = req.body;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        if (predeterminada) {
            await client.query('UPDATE metodos_pago SET predeterminada = false WHERE cliente_id = $1', [req.params.id]);
        }
        const result = await client.query(
            `UPDATE metodos_pago SET titular = COALESCE($1, titular), predeterminada = COALESCE($2, predeterminada)
             WHERE id = $3 AND cliente_id = $4 RETURNING *`,
            [titular ?? null, predeterminada ?? null, req.params.mpId, req.params.id]
        );
        if (result.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Método de pago no encontrado' }); }
        await client.query('COMMIT');
        res.json({ message: 'Método de pago actualizado', metodo: result.rows[0] });
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}));

app.delete('/api/clientes/:id/metodos-pago/:mpId', asyncRoute(async (req, res) => {
    await pool.query('DELETE FROM metodos_pago WHERE id = $1 AND cliente_id = $2', [req.params.mpId, req.params.id]);
    res.json({ message: 'Método de pago eliminado' });
}));

// =========================================================
// VERIFICACIÓN DE SOCIO (público) — lo usa el QR de la
// tarjeta virtual para que en tienda física puedan validar
// al socio y ver su nivel y puntos. No expone datos sensibles.
// =========================================================
app.get('/api/socio/:codigo', asyncRoute(async (req, res) => {
    const c = await pool.query(
        `SELECT id, nombre, etapa_crm, fecha_registro, preferencias->>'tarjeta' AS tarjeta FROM clientes
         WHERE codigo_socio = $1 AND estado_cliente = 'activo'`,
        [req.params.codigo]
    );
    if (c.rows.length === 0) return res.status(404).json({ message: 'Socio no encontrado' });
    const rec = await estadoRecompensas(c.rows[0].id);
    // Pantalla pública (la ve el personal en tienda): nada de correo,
    // teléfono, pedidos ni cuánto ha gastado. Sí el nivel, sus beneficios,
    // los puntos y el diseño de tarjeta que eligió el cliente.
    res.json({
        codigo: req.params.codigo,
        nombre: c.rows[0].nombre,
        miembro_desde: c.rows[0].fecha_registro,
        nivel: { clave: rec.nivel.clave, nombre: rec.nivel.nombre, multiplicador: rec.nivel.multiplicador },
        siguiente_nivel: rec.siguiente_nivel ? { clave: rec.siguiente_nivel.clave, nombre: rec.siguiente_nivel.nombre } : null,
        progreso: rec.progreso,
        puntos: rec.puntos,
        valor_en_dinero: rec.valor_en_dinero,
        valor_punto: rec.valor_punto,
        terminacion: String(c.rows[0].id).padStart(4, '0').slice(-4),
        tarjeta: ['kzk', 'clasica', 'tiburon'].includes(c.rows[0].tarjeta) ? c.rows[0].tarjeta : 'kzk',
        verificado_en: new Date().toISOString(),
    });
}));

// =========================================================
// FAVORITOS DEL CLIENTE
// =========================================================

app.get('/api/clientes/:id/favoritos', asyncRoute(async (req, res) => {
    const result = await pool.query(
        `SELECT f.id AS favorito_id, f.fecha AS fecha_agregado,
                p.*, c.nombre AS categoria_nombre
         FROM favoritos f
         JOIN productos p ON f.producto_id = p.id
         LEFT JOIN categorias c ON p.categoria_id = c.id
         WHERE f.cliente_id = $1 ORDER BY f.fecha DESC`,
        [req.params.id]
    );
    res.json(result.rows.map(productoPublico));
}));

app.post('/api/clientes/:id/favoritos', asyncRoute(async (req, res) => {
    const { producto_id } = req.body;
    if (!producto_id) return res.status(400).json({ message: 'producto_id es requerido' });
    const disponible = await pool.query('SELECT 1 FROM productos WHERE id = $1 AND activo', [Number(producto_id) || 0]);
    if (!disponible.rows.length) return res.status(404).json({ message: 'Ese producto ya no está disponible' });
    await pool.query(
        `INSERT INTO favoritos (cliente_id, producto_id) VALUES ($1, $2)
         ON CONFLICT (cliente_id, producto_id) DO NOTHING`,
        [req.params.id, producto_id]
    );
    res.status(201).json({ message: 'Agregado a favoritos' });
}));

app.delete('/api/clientes/:id/favoritos/:productoId', asyncRoute(async (req, res) => {
    await pool.query('DELETE FROM favoritos WHERE cliente_id = $1 AND producto_id = $2', [req.params.id, req.params.productoId]);
    res.json({ message: 'Quitado de favoritos' });
}));

// "Regresar al carrito": el cliente creó un pedido sin pagar (PayPal, SPEI o
// tienda) y quiere cambiar el método de pago, la dirección o los productos.
// El pedido se cancela sin aviso por correo (no fue una compra), sus
// productos vuelven al carrito y deja de mostrarse en Mis pedidos.
app.post('/api/pedidos/:id/al-carrito', requireCliente, asyncRoute(async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('kz-compra'), $1)`, [req.cliente.id]);
        const pedido = (await client.query('SELECT * FROM pedidos WHERE id = $1 FOR UPDATE', [Number(req.params.id) || 0])).rows[0];
        if (!pedido || Number(pedido.cliente_id) !== Number(req.cliente.id)) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Pedido no encontrado' }); }
        if (pedido.estado !== 'pendiente' || pedido.pago_estado !== 'pendiente' || !['paypal', 'spei', 'tienda'].includes(pedido.metodo_tipo)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ message: pedido.pago_estado === 'pagado' ? 'Este pedido ya está pagado.' : 'Este pedido ya no se puede regresar al carrito.' });
        }
        if (pedido.pago_reportado) {
            await client.query('ROLLBACK');
            return res.status(400).json({ message: 'Ya nos avisaste que pagaste este pedido; si fue un error, escríbenos desde Soporte.' });
        }
        const cup = pedido.cupon_id ? (await client.query('SELECT codigo FROM cupones WHERE id = $1', [pedido.cupon_id])).rows[0] : null;
        await cancelarPedido(client, pedido);
        const n = await regresarAlCarrito(client, pedido);
        await client.query(`UPDATE pedidos SET regresado_carrito = TRUE, estado_notificado = 'cancelado',
            notas = CONCAT_WS(' · ', NULLIF(notas, ''), 'El cliente lo regresó al carrito antes de pagar') WHERE id = $1`, [pedido.id]);
        await registrarProceso(client, pedido.id, 'cancelacion', 'El cliente regresó los productos al carrito antes de pagar; se liberó el stock apartado');
        await client.query('COMMIT');
        res.json({ message: n ? 'Tus productos regresaron al carrito.' : 'El pedido se canceló, pero sus productos ya no están disponibles.', productos: n, cupon: cup ? cup.codigo : null });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        res.status(400).json({ message: seg.mensajeSeguro(error) });
    } finally {
        client.release();
    }
}));

// Cancelar un pedido propio (solo si aún no se procesó) y devolver stock
app.put('/api/pedidos/:id/cancelar', requireCliente, asyncRoute(async (req, res) => {
    const cliente_id = req.cliente.id;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const pedidoRes = await client.query('SELECT * FROM pedidos WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (pedidoRes.rows.length === 0) throw new Error('Pedido no encontrado');
        const pedido = pedidoRes.rows[0];

        if (Number(pedido.cliente_id) !== Number(cliente_id)) {
            throw new Error('No puedes cancelar este pedido');
        }
        if (!['pendiente', 'confirmado'].includes(pedido.estado)) {
            throw new Error('Este pedido ya está en preparación y no se puede cancelar en línea');
        }

        const { canjeados, reembolso_paypal, reembolso_monedero } = await cancelarPedido(client, pedido);
        await client.query('COMMIT');
        liberarGuiaEnvia(pedido.id);
        const partes = ['Pedido cancelado'];
        if (reembolso_paypal) partes.push(`te devolvimos ${formatoMXN(reembolso_paypal.monto)} por PayPal (puede tardar unos días en verse en tu tarjeta)`);
        if (reembolso_monedero) partes.push(`${formatoMXN(reembolso_monedero)} regresaron a tu monedero`);
        if (canjeados > 0) partes.push(`se devolvieron ${canjeados} puntos`);
        res.json({ message: partes.join('; ') + '.' });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ message: seg.mensajeSeguro(error) });
    } finally {
        client.release();
    }
}));

// =========================================================
// A PARTIR DE AQUÍ TODO /api/admin REQUIERE SESIÓN INTERNA
// =========================================================
app.use('/api/admin', requireUsuario);

// ---------------------------------------------------------
// CONTROL DE ACCESO POR MÓDULO (ERP 3.5)
// El menú oculta lo que no le toca a cada rol, pero eso no basta: aquí
// el servidor valida cada llamada. Cada regla dice qué permisos (de
// permisos.js) dan acceso a esa ruta; basta con tener uno. La primera
// regla que coincide decide. Sin regla, solo el administrador entra.
// Las lecturas son más amplias que las escrituras porque varias
// pantallas consultan datos de otro módulo (p. ej. el inventario lee
// proveedores); modificar algo exige el permiso de esa sección.
// ---------------------------------------------------------
const LEER = ['GET'];
const TODO = ['GET', 'POST', 'PUT', 'DELETE'];
const PERMISOS_API = [
    // Cualquier usuario interno
    { ruta: /^\/(whoami|roles)$/,                     metodos: LEER, permisos: ['*'] },
    { ruta: /^\/mi-password$/,                         metodos: ['PUT'], permisos: ['*'] },
    { ruta: /^\/mi-2fa(\/|$)/,                          metodos: TODO, permisos: ['*'] },
    { ruta: /^\/avisos$/,                               metodos: LEER, permisos: ['*'] },
    { ruta: /^\/notificaciones(\/(leer|preferencias))?$/, metodos: TODO, permisos: ['*'] },
    // CRM
    { ruta: /^\/clientes\/\d+\/pedidos$/,              metodos: LEER, permisos: ['clientes', 'pedidos', 'ordenes-erp', 'ordenes-compra'] },
    { ruta: /^\/clientes\/\d+\/cupones$/,               metodos: TODO, permisos: ['cupones'] },
    // Con 'clientes' se consulta la ficha, se registran interacciones, se
    // escribe al cliente y se confirma su correo; editar sus datos o su etapa
    // pide 'clientes-editar' (Soporte consulta pero no edita).
    { ruta: /^\/clientes(\/|$)/,                       metodos: LEER, permisos: ['clientes'] },
    { ruta: /^\/clientes\/\d+\/(interacciones|correo|correo-confirmado)$/, metodos: ['POST', 'PUT'], permisos: ['clientes'] },
    { ruta: /^\/clientes(\/|$)/,                       metodos: TODO, permisos: ['clientes-editar'] },
    { ruta: /^\/interacciones(\/|$)/,                  metodos: TODO, permisos: ['interacciones', 'clientes'] },
    { ruta: /^\/resenas(\/\d+)?$/,                   metodos: TODO, permisos: ['evaluaciones'] },
    { ruta: /^\/tickets(\/|$)/,                        metodos: TODO, permisos: ['soporte'] },
    { ruta: /^\/cupones(\/\d+|\/clientes|\/audiencia|\/masivo|\/lotes\/\d+\/cancelar)?$/, metodos: TODO, permisos: ['cupones'] },
    { ruta: /^\/soporte\/(resumen|buscar)$/,            metodos: LEER, permisos: ['centro-soporte'] },
    { ruta: /^\/reportes$/,                            metodos: LEER, permisos: ['reportes'] },
    { ruta: /^\/dashboard$/,                           metodos: LEER, permisos: ['dashboard'] },
    { ruta: /^\/chatbot-consultas$/,                   metodos: LEER, permisos: ['chatbot'] },
    { ruta: /^\/garantias(\/|$)/,                      metodos: TODO, permisos: ['garantias'] },
    { ruta: /^\/reclamos(\/|$)/,                       metodos: TODO, permisos: ['garantias'] },
    // Pedidos de clientes: se gestionan desde CRM, ERP o SCM
    { ruta: /^\/pedidos$/,                             metodos: LEER, permisos: ['pedidos'] },
    { ruta: /^\/facturas(\/|$)/,                       metodos: TODO, permisos: ['pedidos', 'ordenes-erp'] },
    { ruta: /^\/devoluciones(\/|$)/,                   metodos: TODO, permisos: ['devoluciones', 'pedidos', 'ordenes-erp', 'inventario'] },
    { ruta: /^\/pedidos\/\d+(\/|$)/,                   metodos: TODO, permisos: ['pedidos', 'ordenes-erp', 'ordenes-compra'] },
    { ruta: /^\/envios\/cp\/\d{5}$/,                     metodos: LEER, permisos: ['pedidos', 'ordenes-erp', 'ordenes-compra', 'orden-nueva'] },
    // SCM
    { ruta: /^\/metricas-productos$/,                  metodos: LEER, permisos: ['dashboard', 'scm', 'inventario', 'reportes-scm', 'productos'] },
    { ruta: /^\/productos(\/|$)/,                      metodos: LEER, permisos: ['productos', 'inventario', 'logistica', 'scm', 'ordenes-compra', 'movimientos'] },
    { ruta: /^\/productos(\/|$)/,                      metodos: TODO, permisos: ['productos-editar'] },
    { ruta: /^\/proveedores(\/|$)/,                    metodos: LEER, permisos: ['proveedores', 'productos', 'inventario', 'ordenes-compra', 'scm'] },
    { ruta: /^\/proveedores(\/|$)/,                    metodos: TODO, permisos: ['proveedores'] },
    { ruta: /^\/movimientos-inventario(\/(motivos|pendientes|\d+\/fecha))?$/, metodos: TODO, permisos: ['movimientos', 'inventario', 'scm'] },
    { ruta: /^\/(ordenes-compra|pedidos-scm)(\/|$)/,   metodos: TODO, permisos: ['ordenes-compra', 'inventario', 'scm'] },
    { ruta: /^\/scm\/nivel$/,                            metodos: ['PUT'], permisos: ['nivel-scm'] },
    { ruta: /^\/scm\/(config|reabasto)$/,               metodos: TODO, permisos: ['ordenes-compra'] },
    { ruta: /^\/scm\//,                                metodos: LEER, permisos: ['scm', 'nivel-scm', 'reportes-scm', 'ordenes-compra'] },
    // ERP
    { ruta: /^\/erp\/(clientes|productos)$/,            metodos: ['POST', 'PUT', 'DELETE'], permisos: ['orden-nueva'] },
    { ruta: /^\/erp\/ordenes(\/procesar)?$/,            metodos: ['POST'], permisos: ['orden-nueva'] },
    { ruta: /^\/erp\/envios$/,                         metodos: ['POST'], permisos: ['orden-nueva'] },
    { ruta: /^\/erp\/ordenes\/\d+\/(estado|guia)$/,      metodos: ['PUT'], permisos: ['ordenes-erp'] },
    { ruta: /^\/erp\/estado$/,                          metodos: ['PUT'], permisos: ['nivel-erp'] },
    { ruta: /^\/erp\/reportes\/guardados(\/|$)/,        metodos: TODO, permisos: ['reportes-erp'] },
    { ruta: /^\/erp\/recursos(\/|$)/,                 metodos: TODO, permisos: ['recursos'] },
    { ruta: /^\/erp\//,                                metodos: LEER, permisos: ['erp', 'ordenes-erp', 'reportes-erp', 'nivel-erp'] },
    // Tienda (Etapa 4)
    { ruta: /^\/promociones(\/|$)/,                    metodos: TODO, permisos: ['promociones'] },
    { ruta: /^\/impuestos(\/|$)/,                      metodos: TODO, permisos: ['impuestos'] },
    { ruta: /^\/monederos(\/|$)/,                      metodos: TODO, permisos: ['monedero'] },
    { ruta: /^\/pagos$/,                                metodos: LEER, permisos: ['pagos', 'pedidos', 'ordenes-erp'] },
    // Cuentas (solo admin; además cada ruta lleva requireAdmin)
    { ruta: /^\/usuarios(\/|$)/,                       metodos: TODO, permisos: ['usuarios'] },
];

// Rutas con el nombre exacto que pide el documento de etapas. Apuntan al
// mismo endpoint del panel (no se duplica la lógica) y se resuelven antes
// del control de permisos, así heredan los mismos permisos.
const ALIAS_API = [
    { metodo: 'POST', ruta: /^\/inventario\/movimiento$/,        destino: () => '/movimientos-inventario' },
    { metodo: 'GET',  ruta: /^\/productos\/(\d+)\/movimientos$/,  destino: (m, req) => { req.query.producto_id = m[1]; return '/movimientos-inventario'; } },
];
app.use('/api/admin', (req, res, next) => {
    const ruta = req.path.replace(/\/+$/, '');
    for (const a of ALIAS_API) {
        const m = a.metodo === req.method && ruta.match(a.ruta);
        if (m) {
            const q = req.url.indexOf('?');
            req.url = a.destino(m, req) + (q >= 0 ? req.url.slice(q) : '');
            break;
        }
    }
    next();
});

app.use('/api/admin', (req, res, next) => {
    const rol = req.usuario && req.usuario.rol;
    if (!PERMISOS[rol]) return res.status(403).json({ message: 'Tu rol ya no existe. Pide al administrador que te asigne Administrador, Ventas, Logística o Soporte.' });
    if (rol === 'admin') return next();
    const ruta = req.path.replace(/\/+$/, '') || '/';
    const regla = PERMISOS_API.find((r) => r.ruta.test(ruta) && r.metodos.includes(req.method));
    if (regla && (regla.permisos.includes('*') || regla.permisos.some((k) => puedeVer(rol, k)))) return next();
    return res.status(403).json({ message: 'Tu rol no tiene acceso a esta sección' });
});

// Bitácora general: todo cambio hecho desde el panel queda registrado
// (quién, qué ruta, qué datos y el resultado). Las acciones con detalle
// propio (inventario, productos, pagos, estados, bajas de clientes) además
// guardan el "antes y después". Nunca se guardan contraseñas ni tokens.
const AUDITORIA_PROPIA = [
    /^\/movimientos-inventario/, /^\/productos(\/\d+)?(\/restock)?$/, /^\/(pedidos|erp\/ordenes)\/\d+\/estado$/,
    /^\/pedidos\/\d+\/registrar-pago$/, /^\/clientes\/\d+$/, /^\/mi-password$/, /^\/monederos\//,
    /^\/facturas(\/|$)/, /^\/devoluciones\//, /^\/mi-2fa(\/|$)/, /^\/notificaciones\//,   // marcar leídas no es un cambio del negocio   // mi-2fa lleva la contraseña: no va a la bitácora genérica
];
function limpiarParaBitacora(obj, nivel = 0) {
    if (obj == null || typeof obj !== 'object' || nivel > 3) return obj;
    const out = Array.isArray(obj) ? [] : {};
    for (const [k, v] of Object.entries(obj)) {
        if (/pass|token|clave|secret|cvv|tarjeta_numero/i.test(k)) { out[k] = '***'; continue; }
        out[k] = typeof v === 'string' ? v.slice(0, 300) : limpiarParaBitacora(v, nivel + 1);
    }
    return out;
}
app.use('/api/admin', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const ruta = req.path.replace(/\/+$/, '');
    // La edición de un cliente (PUT /clientes/:id) sí va aquí; su baja (DELETE) ya se audita.
    const propia = AUDITORIA_PROPIA.some((r) => r.test(ruta)) && !(req.method === 'PUT' && /^\/clientes\/\d+$/.test(ruta));
    if (propia) return next();
    res.on('finish', () => {
        if (res.statusCode >= 400) return;
        const partes = ruta.split('/').filter(Boolean);
        const id = partes.find((x) => /^\d+$/.test(x)) || null;
        auditar(pool, req, {
            accion: `${req.method} ${ruta.replace(/\/\d+/g, '/:id')}`.slice(0, 40),
            entidad: (partes[0] || 'panel').slice(0, 40), entidad_id: id,
            despues: limpiarParaBitacora(req.body || {}),
        }).catch((e) => console.error('Bitácora:', e.message));
    });
    next();
});

// ---------------------------------------------------------
// FACTURACIÓN Y DEVOLUCIONES (equipo). Van aquí, después de la sesión
// interna y del control de permisos: registradas antes, Express las
// atendía sin pedir login.
// ---------------------------------------------------------
app.get('/api/admin/facturas', asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT f.*, p.numero_orden, c.nombre AS cliente_nombre, u.nombre AS usuario_nombre FROM facturas f
         JOIN pedidos p ON p.id = f.pedido_id LEFT JOIN clientes c ON c.id = f.cliente_id LEFT JOIN usuarios u ON u.id = f.usuario_id
         ORDER BY f.id DESC LIMIT 300`);
    res.json({ facturas: r.rows, activo: facturama.configurado(), modo: facturama.CFG.modo });
}));
// El equipo factura un pedido por su número (p. ej. una venta de mostrador del ERP)
app.post('/api/admin/facturas', asyncRoute(async (req, res) => {
    const v = validarFiscales(req.body || {});
    if (v.error) return res.status(400).json({ message: v.error });
    const p = (await pool.query('SELECT id FROM pedidos WHERE numero_orden = $1', [String(req.body.numero_orden || '').trim().toUpperCase()])).rows[0];
    if (!p) return res.status(404).json({ message: 'No encontré ese número de pedido' });
    try {
        const f = await facturarPedido(p.id, v.datos, { usuario_id: req.usuario.id }, req);
        res.status(201).json({ message: 'Factura generada', factura: f });
    } catch (e) { errorFactura(res, e); }
}));
app.post('/api/admin/facturas/:id/cancelar', asyncRoute(async (req, res) => {
    const motivo = ['02', '03'].includes(req.body.motivo) ? req.body.motivo : null;
    const detalle = String(req.body.detalle || '').trim();
    if (!motivo) return res.status(400).json({ message: 'Elige el motivo de cancelación' });
    if (detalle.length < 10) return res.status(400).json({ message: 'Explica por qué se cancela (al menos 10 caracteres)' });
    const f = (await pool.query('SELECT * FROM facturas WHERE id = $1', [req.params.id])).rows[0];
    if (!f) return res.status(404).json({ message: 'Factura no encontrada' });
    if (f.estado === 'cancelada') return res.status(400).json({ message: 'La factura ya estaba cancelada' });
    try {
        const r = await facturama.cancelar(f.facturama_id, motivo);
        const estado = r.estado === 'canceled' ? 'cancelada' : 'cancelando';
        await pool.query('UPDATE facturas SET estado = $2, motivo_cancelacion = $3 WHERE id = $1', [f.id, estado, motivo]);
        await auditar(pool, req, { accion: 'factura_cancelada', entidad: 'pedido', entidad_id: f.pedido_id, antes: { estado: f.estado }, despues: { estado, uuid: f.uuid }, motivo: `${motivo}: ${detalle}` });
        res.json({ message: estado === 'cancelada' ? 'Factura cancelada ante el SAT' : 'Cancelación enviada; el SAT la está procesando', estado });
    } catch (e) { errorFactura(res, e); }
}));

// Devoluciones: equipo
app.get('/api/admin/devoluciones', asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT d.*, ${SQL_GUIA_CAMBIO}, p.numero_orden, p.metodo_tipo, p.total AS total_pedido, c.nombre AS cliente_nombre, c.correo AS cliente_correo,
                ur.nombre AS revisado_nombre, uc.nombre AS cerrado_nombre,
                EXISTS (SELECT 1 FROM facturas f WHERE f.pedido_id = p.id AND f.estado = 'timbrada') AS facturado,
                COALESCE(json_agg(json_build_object('id', di.id, 'nombre', pr.nombre, 'producto_id', di.producto_id, 'cantidad', di.cantidad,
                                                    'monto', di.monto, 'reingresa', di.reingresa, 'stock', pr.stock, 'activo', pr.activo) ORDER BY di.id)
                         FILTER (WHERE di.id IS NOT NULL), '[]') AS items
         FROM devoluciones d JOIN pedidos p ON p.id = d.pedido_id LEFT JOIN clientes c ON c.id = d.cliente_id
         LEFT JOIN usuarios ur ON ur.id = d.revisado_por LEFT JOIN usuarios uc ON uc.id = d.cerrado_por
         LEFT JOIN devolucion_items di ON di.devolucion_id = d.id LEFT JOIN productos pr ON pr.id = di.producto_id
         GROUP BY d.id, p.id, c.id, ur.id, uc.id ORDER BY d.id DESC LIMIT 300`);
    res.json({ devoluciones: r.rows, motivos: DEV.motivos, vias: DEV.vias, estados: DEV.estados, umbral_admin: DEV.umbralAdmin });
}));

app.post('/api/admin/devoluciones/:id/revisar', asyncRoute(async (req, res) => {
    const aprobar = req.body.decision === 'aprobar';
    const nota = String(req.body.nota || '').trim().slice(0, 1000);
    if (!aprobar && nota.length < 10) return res.status(400).json({ message: 'Explica al cliente por qué se rechaza (al menos 10 caracteres)' });
    const d = (await pool.query('SELECT * FROM devoluciones WHERE id = $1', [req.params.id])).rows[0];
    if (!d) return res.status(404).json({ message: 'Devolución no encontrada' });
    if (d.estado !== 'solicitada') return res.status(400).json({ message: 'Esta devolución ya se revisó' });
    await pool.query('UPDATE devoluciones SET estado = $2, nota_equipo = $3, revisado_por = $4 WHERE id = $1', [d.id, aprobar ? 'aprobada' : 'rechazada', nota || null, req.usuario.id]);
    await auditar(pool, req, { accion: aprobar ? 'devolucion_aprobada' : 'devolucion_rechazada', entidad: 'pedido', entidad_id: d.pedido_id, despues: { folio: d.folio, monto: d.monto }, motivo: nota || null });
    const dir = process.env.DEVOLUCIONES_DIRECCION || 'la dirección que te indicaremos por correo';
    avisarDevolucion(d, aprobar ? 'Tu devolución fue aprobada' : 'Tu devolución no fue aprobada', aprobar
        ? `Aprobamos tu devolución. Empaca el producto con sus accesorios, escribe el folio ${d.folio} en la caja y envíalo a ${dir}. Cuando lo recibamos y lo revisemos, ${d.resolucion === 'cambio' ? 'te enviamos el cambio' : `te reembolsamos ${formatoMXN(d.monto)}`}.${nota ? '\n\nNota del equipo: ' + nota : ''}`
        : `Revisamos tu solicitud y no pudimos aprobarla: ${nota}\n\nSi tienes dudas, responde este correo o escríbenos en Soporte.`);
    res.json({ message: aprobar ? 'Devolución aprobada; le avisamos al cliente cómo enviarla' : 'Devolución rechazada; le avisamos al cliente' });
}));

app.post('/api/admin/devoluciones/:id/recibir', asyncRoute(async (req, res) => {
    const nota = String(req.body.nota || '').trim().slice(0, 1000);
    const marcas = Array.isArray(req.body.items) ? req.body.items : [];
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const d = (await client.query('SELECT * FROM devoluciones WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
        if (!d) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Devolución no encontrada' }); }
        if (d.estado !== 'aprobada') { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Solo se recibe una devolución aprobada' }); }
        const items = (await client.query('SELECT di.*, p.costo_unitario, p.precio FROM devolucion_items di LEFT JOIN productos p ON p.id = di.producto_id WHERE di.devolucion_id = $1', [d.id])).rows;
        let reingresan = 0;
        for (const it of items) {
            const vuelve = !!(marcas.find((m) => Number(m.id) === it.id) || {}).reingresa;
            await client.query('UPDATE devolucion_items SET reingresa = $2 WHERE id = $1', [it.id, vuelve]);
            if (vuelve && it.producto_id) {
                // La pieza vuelve a venta: entrada de inventario con fecha del servidor
                await client.query('UPDATE productos SET stock = stock + $1 WHERE id = $2', [it.cantidad, it.producto_id]);
                await client.query(
                    `INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, motivo, motivo_tipo, usuario_id, valor)
                     VALUES ($1,'entrada',$2,$3,'devolucion_cliente',$4,$5)`,
                    [it.producto_id, it.cantidad, `Devolución ${d.folio}`, req.usuario.id, redondear(Number(it.costo_unitario || it.precio || 0) * it.cantidad)]);
                reingresan += it.cantidad;
            }
        }
        await client.query(`UPDATE devoluciones SET estado = 'recibida', nota_equipo = COALESCE(NULLIF($2, ''), nota_equipo) WHERE id = $1`, [d.id, nota]);
        await auditar(client, req, { accion: 'devolucion_recibida', entidad: 'pedido', entidad_id: d.pedido_id, despues: { folio: d.folio, piezas_a_venta: reingresan }, motivo: nota || null });
        await client.query('COMMIT');
        avisarDevolucion(d, 'Recibimos tu devolución', `Ya llegó tu devolución y la estamos revisando. ${d.resolucion === 'cambio' ? 'En cuanto salga tu cambio te mandamos la guía.' : `En breve te reembolsamos ${formatoMXN(d.monto)}.`}`);
        res.json({ message: `Recibida. ${reingresan ? reingresan + ' pieza(s) regresaron a inventario.' : 'Ninguna pieza regresó a venta.'}` });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
}));

// Datos para enviar el cambio: con qué paquetería sale, a dónde y en cuántas cajas.
app.get('/api/admin/devoluciones/:id/envia', asyncRoute(async (req, res) => {
    const d = (await pool.query('SELECT * FROM devoluciones WHERE id = $1', [req.params.id])).rows[0];
    if (!d) return res.status(404).json({ message: 'Devolución no encontrada' });
    const x = await datosGuiaCambio(d);
    res.json({ activo: envia.configurado() && !!x.destino, destino: x.destino, faltan: x.destino ? envia.faltaDestino(x.destino) : [], estados: envia.ESTADOS,
        cajas: x.cajas, eleccion: x.p.envio_carrier ? { carrier: x.p.envio_carrier, nombre: x.p.envio_servicio_nombre } : null });
}));
app.get('/api/admin/devoluciones/:id/rastreo', asyncRoute(async (req, res) => {
    const d = (await pool.query('SELECT * FROM devoluciones WHERE id = $1', [req.params.id])).rows[0];
    if (!d) return res.status(404).json({ message: 'Devolución no encontrada' });
    res.json(await rastreoDeDevolucion(d, { forzar: req.query.actualizar === '1' }));
}));

app.post('/api/admin/devoluciones/:id/cerrar', limiteDinero, (req, res, next) => rutaEnvio(unaGuiaALaVez('d', cerrarDevolucion))(req, res, next));
async function cerrarDevolucion(req, res) {
    const accion = req.body.accion === 'cambiar' ? 'cambiar' : 'reembolsar';
    // Cambio con guía de la paquetería: se genera antes de tocar el inventario;
    // si algo falla después, la guía se cancela.
    let nueva = null;   // { g, servicioNombre, destino, cajas }
    let manual = null;
    if (accion === 'cambiar') {
        if (req.body.generar) {
            const d0 = (await pool.query('SELECT * FROM devoluciones WHERE id = $1', [req.params.id])).rows[0];
            if (!d0) return res.status(404).json({ message: 'Devolución no encontrada' });
            if (d0.estado !== 'recibida') return res.status(400).json({ message: 'Primero registra que se recibió el producto' });
            nueva = await generarGuiaCambio(d0, req.body.destino);
        } else {
            manual = leerGuia(req.body);
            if (!manual.guia) return res.status(400).json({ message: 'Escribe la paquetería y el número de guía del envío del cambio' });
        }
    }
    let guardado = false;
    const descartar = async () => { if (nueva && !guardado) await descartarGuia({ pedidoId: (await pool.query('SELECT pedido_id FROM devoluciones WHERE id = $1', [req.params.id])).rows[0].pedido_id, devolucionId: Number(req.params.id), ...nueva, usuarioId: req.usuario.id }); };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const d = (await client.query('SELECT * FROM devoluciones WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
        if (!d) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Devolución no encontrada' }); }
        if (d.estado !== 'recibida') { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Primero registra que se recibió el producto' }); }
        const p = (await client.query('SELECT * FROM pedidos WHERE id = $1', [d.pedido_id])).rows[0];
        const items = (await client.query('SELECT di.*, pr.nombre, pr.stock, pr.costo_unitario, pr.precio FROM devolucion_items di LEFT JOIN productos pr ON pr.id = di.producto_id WHERE di.devolucion_id = $1', [d.id])).rows;

        if (accion === 'cambiar') {
            const guia = nueva ? nueva.g.guia : manual.guia;
            const transportista = nueva ? nombrePaqueteria(nueva.g.carrier) : manual.transportista;
            if (manual) respetarPaqueteria(req, p, transportista);
            for (const it of items) {
                const pr = (await client.query('SELECT stock FROM productos WHERE id = $1 FOR UPDATE', [it.producto_id])).rows[0];
                if (!pr || pr.stock < it.cantidad) { await client.query('ROLLBACK'); return res.status(400).json({ message: `No hay existencias de "${it.nombre}" para el cambio; ofrécele el reembolso` }); }
                await client.query('UPDATE productos SET stock = stock - $1 WHERE id = $2', [it.cantidad, it.producto_id]);
                await client.query(
                    `INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, motivo, motivo_tipo, usuario_id, valor)
                     VALUES ($1,'salida',$2,$3,'reemplazo_cliente',$4,$5)`,
                    [it.producto_id, it.cantidad, `Cambio por devolución ${d.folio}`, req.usuario.id, redondear(Number(it.costo_unitario || it.precio || 0) * it.cantidad)]);
            }
            await client.query(`UPDATE devoluciones SET estado = 'cambiada', reembolso_ref = $2, cerrado_por = $3, guia = $4, transportista = $5 WHERE id = $1`, [d.id, `Guía ${guia}`, req.usuario.id, guia, transportista]);
            if (nueva) await guardarEnvio(client, { pedidoId: d.pedido_id, devolucionId: d.id, ...nueva, usuarioId: req.usuario.id });
            await registrarProceso(client, d.pedido_id, 'envio', `Cambio ${d.folio} enviado con ${transportista}, guía ${guia}${nueva && nueva.g.precio != null ? ` · costo ${formatoMXN(nueva.g.precio)}` : ''}`, { usuarioId: req.usuario.id, automatico: false });
            await auditar(client, req, { accion: 'devolucion_cambio', entidad: 'pedido', entidad_id: d.pedido_id, despues: { folio: d.folio, guia, transportista } });
            await client.query('COMMIT');
            guardado = true;
            avisarDevolucion(d, 'Tu cambio va en camino', `Enviamos tu cambio de ${items.map((i) => `${i.cantidad} × ${i.nombre}`).join(', ')}. Paquetería: ${transportista}. Número de guía: ${guia}.`);
            return res.json({ message: `Cambio enviado con ${transportista}, guía ${guia}; se descontó del inventario y le avisamos al cliente`, guia, transportista, etiqueta_url: nueva ? nueva.g.etiqueta_url : null });
        }

        // Reembolso
        if (Number(d.monto) > DEV.umbralAdmin && req.usuario.rol !== 'admin') {
            await client.query('ROLLBACK');
            return res.status(403).json({ message: `Los reembolsos mayores a ${formatoMXN(DEV.umbralAdmin)} los autoriza un administrador` });
        }
        const via = d.reembolso_via || viasDevolucion(p.metodo_tipo)[0];
        let ref = null;
        let ppDev = null;   // el reembolso de PayPal se hace al final (ver abajo)
        if (via === 'paypal') {
            ppDev = (await client.query(`SELECT * FROM pagos_paypal WHERE pedido_id = $1 AND estado = 'capturada' ORDER BY id DESC LIMIT 1`, [p.id])).rows[0];
            if (!ppDev) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'No encontré el cobro de PayPal de este pedido; reembolsa al monedero' }); }
            if (!paypal.configurado()) { await client.query('ROLLBACK'); return res.status(503).json({ message: 'PayPal no está configurado en el servidor' }); }
        } else if (via === 'monedero') {
            const m = await monederoDe(client, p.cliente_id, { bloquear: true });
            const mov = await moverMonedero(client, m, { tipo: 'reembolso', monto: Number(d.monto), concepto: `Devolución ${d.folio}`, pedidoId: p.id, usuarioId: req.usuario.id });
            ref = `Monedero mov. ${mov.id}`;
        } else {
            const comp = String(req.body.comprobante || '').trim().slice(0, 60);
            if (comp.length < 4) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Escribe el folio de la transferencia del reembolso' }); }
            const dup = (await client.query(`SELECT folio FROM devoluciones WHERE reembolso_ref = $1`, [`Transferencia ${comp}`])).rows[0];
            if (dup) { await client.query('ROLLBACK'); return res.status(400).json({ message: `Ese folio ya se usó en la devolución ${dup.folio}` }); }
            ref = `Transferencia ${comp}`;
        }
        // Se retiran los puntos que dio la parte devuelta de la compra
        const ganados = Number((await client.query(`SELECT COALESCE(SUM(puntos), 0) AS n FROM movimientos_puntos WHERE pedido_id = $1 AND tipo = 'ganado'`, [p.id])).rows[0].n);
        const pagado = Math.max(1, Number(p.total) - Number(p.envio || 0));
        const retirar = Math.floor(ganados * Math.min(1, (Number(d.monto) - (d.incluye_envio ? Number(p.envio) : 0)) / pagado));
        if (retirar > 0 && p.cliente_id) {
            await client.query('UPDATE clientes SET puntos = puntos - $1 WHERE id = $2', [retirar, p.cliente_id]);
            await client.query(`INSERT INTO movimientos_puntos (cliente_id, tipo, puntos, motivo, pedido_id) VALUES ($1,'ajuste',$2,$3,$4)`,
                [p.cliente_id, -retirar, `Devolución ${d.folio}`, p.id]);
        }
        // El dinero sale al final, cuando el resto ya se aplicó. El Request-Id
        // fijo hace que un reintento no reembolse dos veces.
        if (ppDev) {
            const r = await paypal.reembolsar(ppDev.captura_id, { monto: d.monto, nota: `Devolución ${d.folio}`, requestId: `kz-dev-${d.id}` });
            ref = `PayPal ${r.id || ''}`.trim();
        }
        await client.query(`UPDATE devoluciones SET estado = 'reembolsada', reembolso_ref = $2, cerrado_por = $3 WHERE id = $1`, [d.id, ref, req.usuario.id]);
        await auditar(client, req, { accion: 'devolucion_reembolsada', entidad: 'pedido', entidad_id: d.pedido_id, despues: { folio: d.folio, monto: d.monto, via, ref, puntos_retirados: retirar } });
        await client.query('COMMIT');
        const facturado = (await pool.query(`SELECT 1 FROM facturas WHERE pedido_id = $1 AND estado = 'timbrada'`, [p.id])).rows.length > 0;
        avisarDevolucion(d, 'Te reembolsamos tu devolución', `Te reembolsamos ${formatoMXN(d.monto)} ${via === 'paypal' ? 'por PayPal (si pagaste con tarjeta, tu banco puede tardar de 5 a 10 días hábiles en reflejarlo)' : via === 'monedero' ? 'en tu monedero Kozmok; ya puedes usarlo' : 'por transferencia'}.${retirar ? ` Se descontaron ${retirar} puntos que te había dado esa parte de la compra.` : ''}`);
        res.json({ message: `Reembolso de ${formatoMXN(d.monto)} hecho (${ref}).${retirar ? ` Se retiraron ${retirar} puntos.` : ''}${facturado ? ' Este pedido tiene factura: emite la nota de crédito en Facturama.' : ''}` });
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        if (e.paypal || e.publico) return res.status(e.status && e.status < 600 ? e.status : 502).json({ message: e.message });
        throw e;
    } finally {
        client.release();
        await descartar();   // guía generada que no se llegó a usar
    }
};

// Consulta de la bitácora (solo administrador: no hay regla para otros roles)
app.get('/api/admin/auditoria', asyncRoute(async (req, res) => {
    const cond = [], val = [];
    const add = (sql, v) => { val.push(v); cond.push(sql.replace('?', '$' + val.length)); };
    if (req.query.entidad) add('entidad = ?', String(req.query.entidad));
    if (req.query.usuario_id) add('usuario_id = ?', Number(req.query.usuario_id));
    if (req.query.accion) add('accion ILIKE ?', '%' + String(req.query.accion) + '%');
    if (req.query.q) add('(motivo ILIKE ? OR entidad_id ILIKE $' + (val.length + 1) + ' OR antes::text ILIKE $' + (val.length + 1) + ' OR despues::text ILIKE $' + (val.length + 1) + ')', '%' + String(req.query.q) + '%');
    if (req.query.desde) add('fecha >= ?::date', String(req.query.desde));
    if (req.query.hasta) add("fecha < (?::date + INTERVAL '1 day')", String(req.query.hasta));
    const antesDe = Number(req.query.antes_de) || null;   // paginación por id
    if (antesDe) add('id < ?', antesDe);
    const r = await pool.query(
        `SELECT id, fecha, usuario_id, usuario_nombre, rol, accion, entidad, entidad_id, antes, despues, motivo, ip, hash
         FROM auditoria ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY id DESC LIMIT 100`, val);
    res.json(r.rows);
}));
// Verifica la cadena de huellas: si alguien cambió o borró un registro
// directo en la base de datos, aquí aparece el primero que no cuadra.
app.get('/api/admin/auditoria/verificar', asyncRoute(async (req, res) => {
    const r = await pool.query(`
        SELECT id, fecha, hash = kz_auditoria_huella(a) AS huella_ok,
               hash_anterior = COALESCE(lag(hash) OVER (ORDER BY id), repeat('0', 64)) AS cadena_ok
        FROM auditoria a ORDER BY id`);
    const malo = r.rows.find((x) => !x.huella_ok || !x.cadena_ok);
    res.json({
        total: r.rows.length, integra: !malo,
        primer_problema: malo ? { id: malo.id, fecha: malo.fecha, motivo: !malo.huella_ok ? 'El contenido del registro fue modificado' : 'Falta o se movió el registro anterior (borrado)' } : null,
    });
}));

// Identidad del usuario interno autenticado (para que el panel valide
// la sesión contra el servidor y no confíe solo en localStorage).
app.get('/api/admin/whoami', (req, res) => res.json(req.usuario));

// Cada persona del equipo cambia su propia contraseña (menú del panel).
const cfg2faUsuario = rutasConfig2fa({ tipo: 'usuario', cuentaDe: (req) => req.usuario.id });
// ---------------------------------------------------------
// Avisos del menú lateral: por sección, cuántas cosas esperan atención (n)
// y cuándo llegó la más reciente (ultimo). El navegador compara con la
// última vez que la persona abrió esa sección y pinta el puntito.
// Solo se calculan las secciones que el rol puede ver.
// ---------------------------------------------------------
const AVISOS_SQL = {
    soporte: `SELECT COUNT(*)::int AS n, MAX(m.fecha) AS ultimo FROM tickets t
               JOIN LATERAL (SELECT autor, fecha FROM ticket_mensajes WHERE ticket_id = t.id ORDER BY fecha DESC, id DESC LIMIT 1) m ON TRUE
               WHERE t.estado IN ('abierto','en_proceso') AND m.autor = 'cliente'`,
    pedidos: `SELECT COUNT(*)::int AS n, MAX(fecha_pedido) AS ultimo FROM pedidos
               WHERE estado IN ('confirmado','procesando') OR (estado = 'pendiente' AND pago_reportado AND pago_estado <> 'pagado')`,
    pagos: `SELECT COUNT(*)::int AS n, MAX(fecha_pedido) AS ultimo FROM pedidos
             WHERE estado = 'pendiente' AND pago_reportado AND pago_estado <> 'pagado'`,
    'ordenes-erp': `SELECT COUNT(*)::int AS n, MAX(fecha_pedido) AS ultimo FROM pedidos WHERE estado IN ('confirmado','procesando')`,
    garantias: `SELECT COUNT(*)::int AS n, MAX(m.fecha) AS ultimo FROM reclamos_garantia r
                 JOIN LATERAL (SELECT autor, fecha FROM reclamo_mensajes WHERE reclamo_id = r.id AND NOT interno ORDER BY fecha DESC, id DESC LIMIT 1) m ON TRUE
                 WHERE r.estado IN ('recibido','diagnostico','reparacion','reemplazo','listo') AND m.autor = 'cliente'`,
    devoluciones: `SELECT COUNT(*)::int AS n, MAX(fecha) AS ultimo FROM devoluciones WHERE estado = 'solicitada'`,
    evaluaciones: `SELECT COUNT(*)::int AS n, MAX(fecha) AS ultimo FROM resenas WHERE fecha > CURRENT_TIMESTAMP - INTERVAL '7 days'`,
    clientes: `SELECT COUNT(*)::int AS n, MAX(fecha_registro) AS ultimo FROM clientes WHERE fecha_registro > CURRENT_TIMESTAMP - INTERVAL '7 days'`,
    monedero: `SELECT COUNT(*)::int AS n, MAX(fecha) AS ultimo FROM movimientos_monedero WHERE tipo = 'recarga' AND estado = 'pendiente'`,
    movimientos: `SELECT COUNT(*)::int AS n, MAX(fecha) AS ultimo FROM movimientos_inventario WHERE estado = 'pendiente'`,
    inventario: `SELECT COUNT(*)::int AS n, NULL::timestamp AS ultimo FROM productos WHERE activo AND stock <= stock_minimo`,
    'ordenes-compra': `SELECT COUNT(*)::int AS n, MAX(fecha_creacion) AS ultimo FROM ordenes_compra WHERE estado = 'pendiente'`,
    seguridad: `SELECT COUNT(*)::int AS n, MAX(fecha) AS ultimo FROM eventos_seguridad WHERE severidad = 'alta' AND fecha > CURRENT_TIMESTAMP - INTERVAL '1 day'`,
};
// Centro de soporte: tickets y reclamos esperando respuesta más devoluciones por revisar.
AVISOS_SQL['centro-soporte'] = `SELECT COALESCE(SUM(n), 0)::int AS n, MAX(ultimo) AS ultimo FROM (
    ${AVISOS_SQL.soporte} UNION ALL ${AVISOS_SQL.garantias} UNION ALL ${AVISOS_SQL.devoluciones}) x`;
app.get('/api/admin/avisos', asyncRoute(async (req, res) => {
    const claves = Object.keys(AVISOS_SQL).filter((k) => puedeVer(req.usuario.rol, k));
    const filas = await Promise.all(claves.map((k) => pool.query(AVISOS_SQL[k]).then((r) => r.rows[0]).catch(() => null)));
    const avisos = {};
    claves.forEach((k, i) => { if (filas[i]) avisos[k] = { n: Number(filas[i].n) || 0, ultimo: filas[i].ultimo }; });
    res.set('Cache-Control', 'no-store');
    res.json(avisos);
}));

notif.rutas(app, asyncRoute);
cupones.rutas(app, { asyncRoute, requireCliente, mismoCliente, puedeVer });

app.get('/api/admin/mi-2fa', cfg2faUsuario.estado);
app.post('/api/admin/mi-2fa/app', limiteAuth, cfg2faUsuario.appIniciar);
app.post('/api/admin/mi-2fa/app/confirmar', limiteAuth, cfg2faUsuario.appConfirmar);
app.post('/api/admin/mi-2fa/correo', limiteAuth, cfg2faUsuario.usarCorreo);
app.post('/api/admin/mi-2fa/desactivar', limiteAuth, cfg2faUsuario.desactivar);
// El administrador puede reiniciarla si alguien del equipo perdió su celular:
// vuelve a pedir el código por correo hasta que configure su app otra vez.
app.post('/api/admin/usuarios/:id/reiniciar-2fa', requireAdmin, asyncRoute(async (req, res) => {
    const u = (await pool.query('UPDATE usuarios SET dosf_metodo = NULL, totp_secreto = NULL, totp_pendiente = NULL, totp_ultimo_paso = NULL, dosf_activado = NULL WHERE id = $1 RETURNING id, nombre, email', [req.params.id])).rows[0];
    if (!u) return res.status(404).json({ message: 'Usuario no encontrado' });
    await seg.registrarEvento(req, { tipo: 'segundo_factor', severidad: 'media', usuario_id: u.id, detalle: `${req.usuario.nombre} reinició la verificación en dos pasos de ${u.nombre}` });
    await enviarCorreo(pool, { para: u.email, tipo: 'seguridad', asunto: 'Se reinició tu verificación en dos pasos del panel de Kozmok',
        cuerpo: `Hola ${u.nombre}:\n\n${req.usuario.nombre} reinició la verificación en dos pasos de tu cuenta del panel. Al entrar te mandaremos el código a este correo; si usabas una app autenticadora, vuelve a configurarla desde tu menú de usuario.` });
    res.json({ message: `Listo: ${u.nombre} recibirá el código por correo al entrar` });
}));

app.put('/api/admin/mi-password', limiteAuth, asyncRoute(async (req, res) => {
    const actual = String(req.body.actual || '');
    const nueva = String(req.body.nueva || '');
    if (!actual || !nueva) return res.status(400).json({ message: 'Escribe tu contraseña actual y la nueva' });
    const u = (await pool.query('SELECT id, nombre, email, password_hash FROM usuarios WHERE id = $1', [req.usuario.id])).rows[0];
    const err = seg.validarPassword(nueva, { correo: u.email, nombre: u.nombre });
    if (err) return res.status(400).json({ message: err });
    if (!(await seg.compararPassword(actual, u.password_hash))) {
        const r = await seg.registrarFallo(req, { ambito: 'usuario', correo: seg.normalizarCorreo(u.email) });
        return res.status(400).json({ message: 'La contraseña actual no es correcta.' + (r.restantes <= 3 ? ` Quedan ${r.restantes} intento(s).` : '') });
    }
    if (await seg.compararPassword(nueva, u.password_hash)) return res.status(400).json({ message: 'La nueva contraseña debe ser distinta de la actual' });
    await pool.query('UPDATE usuarios SET password_hash = $1, password_debil = FALSE, cambiar_password = FALSE WHERE id = $2', [await seg.hashPassword(nueva), u.id]);
    const cerradas = await seg.revocarSesionesDe('usuario', u.id, 'cambio de contraseña', req.sesion.id);
    await seg.registrarEvento(req, { tipo: 'cambio_password', severidad: 'info', usuario_id: u.id, detalle: `Cambio de contraseña del equipo; ${cerradas} sesión(es) cerradas` });
    // Aviso por correo, igual que en la tienda: si no fue la persona, se entera.
    await enviarCorreo(pool, { para: u.email, tipo: 'seguridad', asunto: 'Tu contraseña del panel de Kozmok cambió',
        cuerpo: `Hola ${u.nombre}:\n\nLa contraseña de tu cuenta del panel de Kozmok se cambió${cerradas ? ` y cerramos ${cerradas} sesión(es) en otros equipos` : ''}.\n\n`
            + `- Fecha: ${new Date().toLocaleString('es-MX', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Mexico_City' })}\n`
            + `- Dispositivo: ${descripcionDispositivo(req.headers['user-agent'])}\n\n`
            + 'Si no fuiste tú, avisa de inmediato a un administrador para que bloquee tu cuenta.' });
    res.json({ message: cerradas ? `Contraseña actualizada. Cerramos ${cerradas} sesión(es) en otros equipos.` : 'Contraseña actualizada' });
}));

// =========================================================
// ADMIN: CLIENTES / CRM
// =========================================================

app.get('/api/admin/clientes', asyncRoute(async (req, res) => {
    const { busqueda, etapa, estado } = req.query;
    const cond = [];
    const values = [];
    let i = 1;
    if (busqueda) { cond.push(`(nombre ILIKE $${i} OR correo ILIKE $${i} OR empresa ILIKE $${i})`); values.push(`%${busqueda}%`); i++; }
    if (etapa && etapa !== 'Todas') { cond.push(`etapa_crm = $${i++}`); values.push(etapa); }
    if (estado === 'activo' || estado === 'inactivo') { cond.push(`estado_cliente = $${i++}`); values.push(estado); }
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';

    const result = await pool.query(
        `SELECT id, nombre, correo, telefono, empresa, ciudad, estado_cliente, etapa_crm, fecha_registro
         FROM clientes ${where} ORDER BY id ASC`,
        values
    );
    res.json(result.rows);
}));

// Baja de cliente en dos pasos:
//   1) Activo con pedidos -> se marca Inactivo (se conserva todo).
//   2) Inactivo (o sin pedidos) -> se elimina por completo: datos, puntos,
//      direcciones, tarjetas, reseñas, tickets, garantías, interacciones.
//      Sus pedidos NO se borran (son ventas e inventario ya registrados):
//      quedan como "Cliente eliminado" para que los reportes no cambien.
//   No se elimina si tiene órdenes en curso (hay que terminarlas o
//   cancelarlas antes, porque cancelar ajusta los puntos del cliente).
app.delete('/api/admin/clientes/:id', requireAdmin, asyncRoute(async (req, res) => {
    const c = await pool.query('SELECT id, nombre, estado_cliente FROM clientes WHERE id = $1', [req.params.id]);
    if (c.rows.length === 0) return res.status(404).json({ message: 'Cliente no encontrado' });
    const cli = c.rows[0];
    const pedidos = await pool.query(
        `SELECT numero_orden, estado FROM pedidos WHERE cliente_id = $1 ORDER BY id`, [cli.id]);
    if (pedidos.rows.length > 0 && cli.estado_cliente === 'activo') {
        await pool.query(`UPDATE clientes SET estado_cliente = 'inactivo', etapa_crm = 'Inactivo' WHERE id = $1`, [cli.id]);
        await auditar(pool, req, { accion: 'cliente_inactivado', entidad: 'cliente', entidad_id: cli.id, antes: { estado: cli.estado_cliente }, despues: { estado: 'inactivo' } });
        return res.json({ message: `${cli.nombre} tiene pedidos: se marcó como inactivo. Si lo eliminas de nuevo se borra por completo.`, resultado: 'inactivo' });
    }
    const enCurso = pedidos.rows.filter((p) => !['entregado', 'cancelado'].includes(p.estado));
    if (enCurso.length > 0) {
        return res.status(400).json({ message: `No se puede eliminar: tiene ${enCurso.length === 1 ? 'una orden' : 'órdenes'} en curso (${enCurso.map((p) => p.numero_orden).join(', ')}). Entrégalas o cancélalas primero.` });
    }
    const db = await pool.connect();
    try {
        await db.query('BEGIN');
        // Sus puntos y su monedero se van con él: es el único caso en que el
        // control interno deja borrar movimientos, y queda en la bitácora.
        const resumen = (await db.query(
            `SELECT c.nombre, c.correo, c.puntos, COALESCE(m.saldo, 0) AS saldo_monedero
             FROM clientes c LEFT JOIN monederos m ON m.cliente_id = c.id WHERE c.id = $1`, [cli.id])).rows[0];
        if (Number(resumen.saldo_monedero) > 0) {
            throw Object.assign(new Error(`No se puede eliminar: tiene ${precioTxt(Number(resumen.saldo_monedero))} en su monedero. Primero hay que devolvérselo.`), { publico: true });
        }
        await auditar(db, req, { accion: 'cliente_eliminado', entidad: 'cliente', entidad_id: cli.id, antes: resumen });
        await db.query(`SET LOCAL kozmok.purga = 'si'`);
        await db.query('UPDATE pedidos SET cliente_id = NULL WHERE cliente_id = $1', [cli.id]);
        await db.query('UPDATE chatbot_consultas SET cliente_id = NULL WHERE cliente_id = $1', [cli.id]);
        await db.query('DELETE FROM clientes WHERE id = $1', [cli.id]);
        await db.query('COMMIT');
    } catch (e) {
        await db.query('ROLLBACK');
        if (e.publico) return res.status(400).json({ message: e.message });
        throw e;
    } finally { db.release(); }
    res.json({
        message: pedidos.rows.length
            ? `${cli.nombre} se eliminó por completo. Sus ${pedidos.rows.length} pedido(s) se conservan como "Cliente eliminado".`
            : `${cli.nombre} se eliminó por completo.`,
        resultado: 'eliminado',
    });
}));

// Alta de cliente desde el panel (equivale al registro, pero lo hace un admin)
// Cuenta creada por el equipo: el cliente recibe un correo con un enlace
// para crear SU contraseña (vence en 72 h). Nadie del equipo la conoce y,
// al usar el enlace, también queda confirmado su correo.
async function invitarClienteNuevo(req, cliente) {
    if (!correo_.configurado()) return false;
    const token = crypto.randomBytes(32).toString('base64url');
    await pool.query(`INSERT INTO recuperaciones (cliente_id, token_hash, expira, ip) VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '72 hours', $3)`,
        [cliente.id, seg.sha256(token), seg.ipDe(req)]);
    const enlace = `${urlPublica(req)}/restablecer.html?token=${token}&nueva=1`;
    await enviarCorreo(pool, {
        para: cliente.correo, tipo: 'registro', cliente_id: cliente.id,
        asunto: 'Te creamos una cuenta en Kozmok: crea tu contraseña',
        cuerpo: `Hola ${cliente.nombre}:\n\n${req.usuario.nombre}, del equipo de Kozmok, te creó una cuenta en la tienda con este correo.`
            + `\n\nPara entrar, crea tu propia contraseña con este enlace (vence en 72 horas y sirve una sola vez):\n${enlace}`
            + `\n\nTu contraseña debe tener al menos 10 caracteres, con mayúsculas, minúsculas, números y un símbolo. Nadie de Kozmok la conoce.`
            + '\n\nSi el enlace vence, usa "¿Olvidaste tu contraseña?" en la pantalla de inicio de sesión. Si no esperabas este correo, ignóralo.',
        boton: { texto: 'Crear mi contraseña', url: enlace },
    });
    return true;
}

app.post('/api/admin/clientes', requireAdmin, asyncRoute(async (req, res) => {
    const { nombre, correo, telefono, empresa, ciudad, estado } = req.body;
    const password = String(req.body.password || '');
    if (!nombre || !correo) return res.status(400).json({ message: 'Nombre y correo son obligatorios' });
    if (!seg.correoValido(seg.normalizarCorreo(correo))) return res.status(400).json({ message: 'El correo no es válido' });
    // La contraseña es opcional: sin ella, el cliente la crea desde el correo.
    if (password) {
        const errPass = seg.validarPassword(password, { correo, nombre });
        if (errPass) return res.status(400).json({ message: errPass });
    }

    const existe = await pool.query('SELECT id FROM clientes WHERE LOWER(correo) = $1', [seg.normalizarCorreo(correo)]);
    if (existe.rows.length > 0) return res.status(400).json({ message: 'Ese correo ya está registrado' });
    // Igual que en el registro de la tienda: el dominio debe existir y recibir correo.
    const dom = await correo_.dominioRecibeCorreo(seg.normalizarCorreo(correo));
    if (!dom.ok) return res.status(400).json({ message: dom.motivo + (dom.sugerencia ? ` ¿Quisiste decir ${dom.sugerencia}?` : '') });

    const hash = await seg.hashPassword(password || crypto.randomBytes(24).toString('base64url') + 'Aa1#');
    let codigoSocio;
    for (let i = 0; i < 5; i++) {
        codigoSocio = generarCodigoSocio();
        const d = await pool.query('SELECT 1 FROM clientes WHERE codigo_socio = $1', [codigoSocio]);
        if (d.rows.length === 0) break;
    }
    const r = await pool.query(
        `INSERT INTO clientes (nombre, correo, password, telefono, empresa, ciudad, estado, codigo_socio, estado_cliente, etapa_crm, correo_verificado)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'activo','Prospecto',$9)
         RETURNING id, nombre, correo, telefono, empresa, ciudad, estado, etapa_crm, fecha_registro, codigo_socio`,
        [nombre, seg.normalizarCorreo(correo), hash, telefono || null, empresa || null, ciudad || null, estado || null, codigoSocio, !correo_.configurado()]
    );
    await pool.query('INSERT INTO metricas_clientes (cliente_id) VALUES ($1) ON CONFLICT (cliente_id) DO NOTHING', [r.rows[0].id]);
    let message = 'Cliente creado';
    if (!password) {
        message = (await invitarClienteNuevo(req, r.rows[0]))
            ? 'Cliente creado. Le mandamos un correo para que cree su propia contraseña (el enlace vence en 72 horas).'
            : 'Cliente creado, pero el correo no está configurado: no se le pudo mandar el enlace para crear su contraseña.';
    } else if (correo_.configurado()) {
        // Con contraseña dada por el equipo: bienvenida con su código para confirmar el correo.
        await enviarCodigoVerificacion(pool, req, r.rows[0], { bienvenida: true, creadaPor: req.usuario.nombre });
        message = 'Cliente creado. Le mandamos un correo de bienvenida con su código para confirmar el correo.';
    }
    res.status(201).json({ message, cliente: r.rows[0] });
}));

app.get('/api/admin/clientes/:id/pedidos', asyncRoute(async (req, res) => {
    const result = await pool.query(
        `SELECT p.id, p.numero_orden, p.fecha_pedido, p.total, p.estado, p.metodo_pago,
                p.pago_estado, p.pago_reportado,
                STRING_AGG(pr.nombre, ', ') AS productos
         FROM pedidos p
         LEFT JOIN pedido_items pi ON p.id = pi.pedido_id
         LEFT JOIN productos pr ON pi.producto_id = pr.id
         WHERE p.cliente_id = $1
         GROUP BY p.id ORDER BY p.fecha_pedido DESC`,
        [req.params.id]
    );
    res.json(result.rows);
}));

// Correo del CRM (Interacciones -> Correo): se manda de verdad al cliente
// por Gmail y queda en Seguridad -> Correos enviados.
app.post('/api/admin/clientes/:id/correo', asyncRoute(async (req, res) => {
    const asunto = String((req.body || {}).asunto || '').trim().slice(0, 150);
    const cuerpo = String((req.body || {}).cuerpo || '').trim().slice(0, 5000);
    if (!asunto) return res.status(400).json({ message: 'Escribe el asunto' });
    if (!cuerpo) return res.status(400).json({ message: 'Escribe el mensaje' });
    const c = await pool.query('SELECT id, correo FROM clientes WHERE id = $1', [req.params.id]);
    if (!c.rows[0]) return res.status(404).json({ message: 'Cliente no encontrado' });
    if (!c.rows[0].correo) return res.status(400).json({ message: 'El cliente no tiene correo registrado' });
    if (!correo.configurado()) return res.status(503).json({ estado: 'sin_smtp', message: 'No se envió: falta configurar la cuenta de Gmail de la tienda en el .env.' });
    const id = await enviarCorreo(pool, { para: c.rows[0].correo, asunto, cuerpo, tipo: 'crm', cliente_id: c.rows[0].id });
    await despacharCorreos();
    const e = (await pool.query('SELECT estado, error FROM correos_salida WHERE id = $1', [id])).rows[0];
    // Interacción real: solo si el correo salió o quedó en cola para reintento
    if (e.estado !== 'error') {
        await registrarInteraccion(c.rows[0].id, req.usuario.id, 'correo',
            `Correo enviado a ${c.rows[0].correo} — «${asunto}»: ${cuerpo.replace(/\s+/g, ' ').slice(0, 160)}${cuerpo.length > 160 ? '…' : ''}`);
    }
    res.json({ estado: e.estado, message: e.estado === 'enviado' ? `Correo enviado a ${c.rows[0].correo}`
        : e.estado === 'pendiente' ? 'Correo en cola: sale en unos segundos' : `No se pudo enviar: ${e.error || 'error desconocido'}` });
}));

app.put('/api/admin/clientes/:id/correo-confirmado', asyncRoute(async (req, res) => {
    const r = await pool.query(
        `UPDATE clientes SET correo_verificado = TRUE, verificacion_hash = NULL, verificacion_intentos = 0
         WHERE id = $1 RETURNING id`, [req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ message: 'Cliente no encontrado' });
    res.json({ success: true });
}));
app.get('/api/admin/clientes/:id', asyncRoute(async (req, res) => {
    const cliente = await pool.query(
        `SELECT id, nombre, correo, telefono, empresa, direccion, ciudad, estado, codigo_postal,
                estado_cliente, etapa_crm, puntos, codigo_socio, fecha_registro, ultimo_login, correo_verificado
         FROM clientes WHERE id = $1`, [req.params.id]);
    if (cliente.rows.length === 0) return res.status(404).json({ message: 'Cliente no encontrado' });
    const metricas = await pool.query('SELECT * FROM metricas_clientes WHERE cliente_id = $1', [req.params.id]);
    const extra = await pool.query(`
        SELECT (SELECT COUNT(*) FROM pedidos      WHERE cliente_id = $1 AND estado <> 'cancelado') AS pedidos,
               (SELECT COUNT(*) FROM resenas      WHERE cliente_id = $1)                          AS resenas,
               (SELECT COUNT(*) FROM tickets      WHERE cliente_id = $1)                          AS tickets,
               (SELECT COUNT(*) FROM tickets      WHERE cliente_id = $1 AND estado IN ('abierto','en_proceso')) AS tickets_abiertos
    `, [req.params.id]);
    const nivel = nivelRecompensas(metricas.rows[0]?.valor_total_compras || 0, metricas.rows[0]?.total_compras || 0).actual;
    res.json({ ...cliente.rows[0], metricas: metricas.rows[0] || null, resumen: extra.rows[0], nivel });
}));

// Editar datos básicos de un cliente desde el CRM
app.put('/api/admin/clientes/:id', asyncRoute(async (req, res) => {
    const { nombre, telefono, empresa, ciudad, estado, estado_cliente } = req.body;
    const r = await pool.query(
        `UPDATE clientes SET
            nombre = COALESCE($1, nombre), telefono = COALESCE($2, telefono),
            empresa = COALESCE($3, empresa), ciudad = COALESCE($4, ciudad),
            estado = COALESCE($5, estado),
            estado_cliente = COALESCE($6, estado_cliente)
         WHERE id = $7 RETURNING id, nombre, correo, telefono, empresa, ciudad, estado, estado_cliente, etapa_crm`,
        [nombre, telefono, empresa, ciudad, estado,
            ['activo', 'inactivo'].includes(estado_cliente) ? estado_cliente : null, req.params.id]
    );
    if (r.rows.length === 0) return res.status(404).json({ message: 'Cliente no encontrado' });
    res.json({ message: 'Cliente actualizado', cliente: r.rows[0] });
}));

// Evaluaciones (reseñas) de un cliente
app.get('/api/admin/clientes/:id/resenas', asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT re.*, p.nombre AS producto_nombre FROM resenas re
         JOIN productos p ON re.producto_id = p.id
         WHERE re.cliente_id = $1 ORDER BY re.fecha DESC`,
        [req.params.id]
    );
    res.json(r.rows);
}));

// Movimientos de puntos de un cliente (Club)
app.get('/api/admin/clientes/:id/puntos', asyncRoute(async (req, res) => {
    const mov = await pool.query(
        'SELECT tipo, puntos, motivo, fecha FROM movimientos_puntos WHERE cliente_id = $1 ORDER BY fecha DESC LIMIT 50',
        [req.params.id]
    );
    const c = await pool.query('SELECT puntos FROM clientes WHERE id = $1', [req.params.id]);
    res.json({ saldo: c.rows[0]?.puntos ?? 0, movimientos: mov.rows });
}));

app.put('/api/admin/clientes/:id/etapa', asyncRoute(async (req, res) => {
    const { etapa_crm } = req.body;
    const validas = ['Prospecto', 'Activo', 'Frecuente', 'Inactivo'];
    if (!validas.includes(etapa_crm)) return res.status(400).json({ message: 'Etapa no válida' });
    const result = await pool.query('UPDATE clientes SET etapa_crm = $1 WHERE id = $2 RETURNING id, nombre, etapa_crm', [etapa_crm, req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ message: 'Cliente no encontrado' });
    res.json({ message: 'Etapa actualizada', cliente: result.rows[0] });
}));

// Historial de interacciones de un cliente
app.get('/api/admin/clientes/:id/interacciones', asyncRoute(async (req, res) => {
    const result = await pool.query(
        `SELECT i.*, u.nombre AS usuario_nombre FROM interacciones i
         LEFT JOIN usuarios u ON i.usuario_id = u.id
         WHERE i.cliente_id = $1 ORDER BY i.fecha DESC`,
        [req.params.id]
    );
    res.json(result.rows);
}));

app.post('/api/admin/clientes/:id/interacciones', asyncRoute(async (req, res) => {
    const r = await interaccionReal(req, Number(req.params.id));
    res.status(r.status).json(r.body);
}));

// =========================================================
// ADMIN: INTERACCIONES (vista global)
// =========================================================
app.get('/api/admin/interacciones', asyncRoute(async (req, res) => {
    const { tipo, cliente_id, desde, hasta, busqueda } = req.query;
    const cond = [];
    const values = [];
    let i = 1;
    if (tipo && tipo !== 'Todos') { cond.push(`i.tipo = $${i++}`); values.push(tipo); }
    if (cliente_id) { cond.push(`i.cliente_id = $${i++}`); values.push(cliente_id); }
    if (desde) { cond.push(`i.fecha >= $${i++}`); values.push(desde); }
    if (hasta) { cond.push(`i.fecha < ($${i++}::date + 1)`); values.push(hasta); }
    if (busqueda) { cond.push(`(i.descripcion ILIKE $${i} OR c.nombre ILIKE $${i})`); values.push(`%${busqueda}%`); i++; }
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const rows = await pool.query(
        `SELECT i.id, i.tipo, i.descripcion, i.fecha, i.cliente_id, i.origen,
                c.nombre AS cliente_nombre, u.nombre AS usuario_nombre
         FROM interacciones i
         JOIN clientes c ON i.cliente_id = c.id
         LEFT JOIN usuarios u ON i.usuario_id = u.id
         ${where} ORDER BY i.fecha DESC LIMIT 300`,
        values
    );
    res.json(rows.rows);
}));

// "Nueva interacción" eligiendo el cliente: mismas reglas que desde su ficha.
app.post('/api/admin/interacciones', asyncRoute(async (req, res) => {
    const r = await interaccionReal(req, Number(req.body.cliente_id));
    res.status(r.status).json(r.body);
}));

// ---------------------------------------------------------
// INTERACCIONES REALES
//   Ninguna se inventa desde el panel: cada tipo corresponde a algo que
//   pasó de verdad y la fecha la pone el servidor.
//     llamada  -> la hace la persona desde su teléfono y registra resultado,
//                 duración y notas.
//     reunion  -> se agenda y se le manda la invitación por correo al cliente.
//     soporte  -> abre un ticket real que el cliente ve en su cuenta (y aviso
//                 por correo).
//     correo   -> se registra al enviarse (POST /clientes/:id/correo).
//     chat     -> solo cuando el cliente usa el asesor en línea.
// ---------------------------------------------------------
async function registrarInteraccion(clienteId, usuarioId, tipo, descripcion, origen = 'equipo') {
    const r = await pool.query(
        `INSERT INTO interacciones (cliente_id, usuario_id, tipo, descripcion, origen) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [clienteId, usuarioId, tipo, String(descripcion).slice(0, 2000), origen]);
    return r.rows[0];
}
const RESULTADOS_LLAMADA = { contesto: 'Contestó', no_contesto: 'No contestó', buzon: 'Buzón de voz', equivocado: 'Número equivocado' };
const MODALIDADES_REUNION = ['Videollamada', 'Presencial', 'Teléfono'];
const fechaLarga = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

async function interaccionReal(req, clienteId) {
    const b = req.body || {};
    const tipo = String(b.tipo || '');
    const c = (await pool.query('SELECT id, nombre, correo, telefono FROM clientes WHERE id = $1', [clienteId])).rows[0];
    if (!c) return { status: 404, body: { message: 'Cliente no encontrado' } };
    const yo = req.usuario;

    if (tipo === 'llamada') {
        const resultado = String(b.resultado || '');
        const minutos = Number(b.duracion_min || 0);
        const notas = String(b.notas || '').trim().slice(0, 1000);
        if (!RESULTADOS_LLAMADA[resultado]) return { status: 400, body: { message: 'Elige cómo terminó la llamada' } };
        if (resultado === 'contesto' && (!Number.isInteger(minutos) || minutos < 1 || minutos > 600)) return { status: 400, body: { message: 'Indica cuántos minutos duró la llamada' } };
        if (resultado === 'contesto' && notas.length < 10) return { status: 400, body: { message: 'Anota de qué se habló (al menos 10 caracteres)' } };
        const tel = c.telefono || 'sin teléfono registrado';
        const i = await registrarInteraccion(c.id, yo.id, 'llamada',
            `Llamada a ${tel}: ${RESULTADOS_LLAMADA[resultado]}${resultado === 'contesto' ? `, ${minutos} min` : ''}.${notas ? ' ' + notas : ''}`);
        return { status: 201, body: { message: 'Llamada registrada', interaccion: i } };
    }

    if (tipo === 'reunion') {
        const fecha = String(b.fecha || ''), hora = String(b.hora || '');
        const modalidad = MODALIDADES_REUNION.includes(b.modalidad) ? b.modalidad : null;
        const agenda = String(b.agenda || '').trim().slice(0, 1000);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^\d{2}:\d{2}$/.test(hora)) return { status: 400, body: { message: 'Elige fecha y hora' } };
        if (new Date(`${fecha}T${hora}`).getTime() < Date.now()) return { status: 400, body: { message: 'La reunión debe ser en una fecha futura' } };
        if (!modalidad) return { status: 400, body: { message: 'Elige la modalidad' } };
        if (agenda.length < 10) return { status: 400, body: { message: 'Escribe el tema de la reunión (al menos 10 caracteres)' } };
        if (!c.correo) return { status: 400, body: { message: 'El cliente no tiene correo para mandarle la invitación' } };
        if (!correo.configurado()) return { status: 503, body: { message: 'No se puede mandar la invitación: falta configurar el Gmail de la tienda en el .env' } };
        const cuando = `${fechaLarga(fecha)} a las ${hora} h`;
        const correoId = await enviarCorreo(pool, {
            para: c.correo, tipo: 'crm', cliente_id: c.id,
            asunto: `Reunión con Kozmok: ${cuando}`,
            cuerpo: `Hola ${c.nombre.split(' ')[0]}:\n\nAgendamos una reunión contigo.\n\nCuándo: ${cuando}\nModalidad: ${modalidad}\nCon: ${yo.nombre}\nTema: ${agenda}\n\n`
                + (modalidad === 'Videollamada' ? 'Te enviaremos el enlace de la videollamada antes de la reunión.\n\n' : modalidad === 'Teléfono' ? `Te llamaremos al ${c.telefono || 'número que tengas registrado'}.\n\n` : '')
                + 'Si necesitas cambiar la fecha, responde a este correo o escríbenos desde Soporte.',
            boton: { texto: 'Ir a Soporte', url: `${urlBase(null)}/soporte.html` },
        });
        await despacharCorreos();
        const e = (await pool.query('SELECT estado, error FROM correos_salida WHERE id = $1', [correoId])).rows[0];
        if (e.estado === 'error') return { status: 502, body: { message: `No se pudo enviar la invitación: ${e.error || 'error del correo'}` } };
        const i = await registrarInteraccion(c.id, yo.id, 'reunion', `Reunión agendada para el ${cuando} (${modalidad}); invitación enviada a ${c.correo}. Tema: ${agenda}`);
        return { status: 201, body: { message: `Reunión agendada; invitación enviada a ${c.correo}`, interaccion: i } };
    }

    if (tipo === 'soporte') {
        const asunto = String(b.asunto || '').trim().slice(0, 160);
        const mensaje = String(b.mensaje || '').trim().slice(0, 4000);
        if (asunto.length < 5) return { status: 400, body: { message: 'Escribe el asunto del ticket' } };
        if (mensaje.length < 10) return { status: 400, body: { message: 'Escribe el mensaje para el cliente (al menos 10 caracteres)' } };
        const t = await crearTicket(c.id, { asunto, categoria: 'general', descripcion: mensaje, prioridad: b.prioridad },
            { autor: 'equipo', usuarioId: yo.id });
        if (c.correo && correo.configurado()) {
            await enviarCorreo(pool, {
                para: c.correo, tipo: 'soporte', cliente_id: c.id,
                asunto: `Te escribimos de Soporte Kozmok (${t.folio})`,
                cuerpo: `Hola ${c.nombre.split(' ')[0]}:\n\n${mensaje}\n\nPuedes responder desde tu cuenta, en Soporte, con el folio ${t.folio}.`,
                boton: { texto: 'Ver el ticket', url: `${urlBase(null)}/soporte.html` },
            });
        }
        return { status: 201, body: { message: `Ticket ${t.folio} abierto; el cliente lo ve en su cuenta`, ticket: t } };
    }

    if (tipo === 'correo') return { status: 400, body: { message: 'Los correos se registran al enviarlos desde la pestaña Correo' } };
    if (tipo === 'chat') return { status: 400, body: { message: 'Los chats se registran solos cuando el cliente usa el asesor en línea' } };
    return { status: 400, body: { message: 'Tipo de interacción no válido' } };
}

// =========================================================
// ADMIN: EVALUACIONES (todas las reseñas)
// =========================================================
app.get('/api/admin/resenas', asyncRoute(async (req, res) => {
    const { estrellas, busqueda, filtro } = req.query;
    const cond = []; const values = []; let i = 1;
    if (estrellas === 'criticas') cond.push('re.calificacion <= 2');
    else if (Number(estrellas) >= 1 && Number(estrellas) <= 5) { cond.push(`re.calificacion = $${i++}`); values.push(Number(estrellas)); }
    if (filtro === 'sin_respuesta') cond.push(`re.respuesta IS NULL AND NOT re.oculta`);
    if (filtro === 'con_comentario') cond.push(`COALESCE(TRIM(re.comentario), '') <> ''`);
    if (filtro === 'ocultas') cond.push('re.oculta');
    if (busqueda) { cond.push(`(p.nombre ILIKE $${i} OR c.nombre ILIKE $${i} OR re.comentario ILIKE $${i})`); values.push(`%${busqueda}%`); i++; }
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const rows = await pool.query(
        `SELECT re.id, re.calificacion, re.comentario, re.fecha, re.respuesta, re.respuesta_fecha, re.oculta,
                c.id AS cliente_id, c.nombre AS cliente_nombre,
                p.id AS producto_id, p.nombre AS producto_nombre, p.imagen_url
         FROM resenas re
         JOIN clientes c ON re.cliente_id = c.id
         JOIN productos p ON re.producto_id = p.id
         ${where} ORDER BY re.fecha DESC LIMIT 300`,
        values
    );
    const stats = (await pool.query(
        `SELECT ROUND(AVG(calificacion) FILTER (WHERE NOT oculta), 2) AS promedio, COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE calificacion <= 2 AND NOT oculta)::int AS criticas,
                COUNT(*) FILTER (WHERE respuesta IS NULL AND NOT oculta)::int AS sin_respuesta,
                COUNT(*) FILTER (WHERE calificacion = 5)::int AS e5, COUNT(*) FILTER (WHERE calificacion = 4)::int AS e4,
                COUNT(*) FILTER (WHERE calificacion = 3)::int AS e3, COUNT(*) FILTER (WHERE calificacion = 2)::int AS e2,
                COUNT(*) FILTER (WHERE calificacion = 1)::int AS e1
         FROM resenas`)).rows[0];
    const peores = await pool.query(
        `SELECT p.id, p.nombre, ROUND(AVG(re.calificacion), 1) AS promedio, COUNT(*)::int AS total
         FROM resenas re JOIN productos p ON p.id = re.producto_id WHERE NOT re.oculta
         GROUP BY p.id, p.nombre HAVING COUNT(*) >= 1 ORDER BY AVG(re.calificacion) ASC, COUNT(*) DESC LIMIT 5`);
    res.json({
        promedio: Number(stats.promedio) || 0, total: stats.total, criticas: stats.criticas, sin_respuesta: stats.sin_respuesta,
        distribucion: { 5: stats.e5, 4: stats.e4, 3: stats.e3, 2: stats.e2, 1: stats.e1 },
        peores: peores.rows.map((x) => ({ ...x, promedio: Number(x.promedio) })),
        resenas: rows.rows,
    });
}));

// Detalle de una reseña: producto, cliente, si la compra está verificada y contexto.
app.get('/api/admin/resenas/:id', asyncRoute(async (req, res) => {
    const re = (await pool.query(
        `SELECT re.*, u.nombre AS respuesta_por_nombre, c.nombre AS cliente_nombre, c.correo AS cliente_correo, c.etapa_crm,
                p.nombre AS producto_nombre, p.marca, p.precio, p.imagen_url, p.activo AS producto_activo
         FROM resenas re JOIN clientes c ON c.id = re.cliente_id JOIN productos p ON p.id = re.producto_id
         LEFT JOIN usuarios u ON u.id = re.respuesta_por WHERE re.id = $1`, [req.params.id])).rows[0];
    if (!re) return res.status(404).json({ message: 'Reseña no encontrada' });
    const [compra, prod, otrasProd, otrasCli, recl] = await Promise.all([
        pool.query(`SELECT pe.id, pe.numero_orden, pe.fecha_pedido, pe.fecha_entrega, pe.estado FROM pedidos pe JOIN pedido_items pi ON pi.pedido_id = pe.id
                    WHERE pe.cliente_id = $1 AND pi.producto_id = $2 ORDER BY pe.fecha_pedido DESC LIMIT 1`, [re.cliente_id, re.producto_id]),
        pool.query(`SELECT ROUND(AVG(calificacion), 2) AS promedio, COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE calificacion = 5)::int AS e5, COUNT(*) FILTER (WHERE calificacion = 4)::int AS e4,
                    COUNT(*) FILTER (WHERE calificacion = 3)::int AS e3, COUNT(*) FILTER (WHERE calificacion = 2)::int AS e2,
                    COUNT(*) FILTER (WHERE calificacion = 1)::int AS e1
                    FROM resenas WHERE producto_id = $1 AND NOT oculta`, [re.producto_id]),
        pool.query(`SELECT re.id, re.calificacion, re.comentario, re.fecha, c.nombre AS cliente_nombre FROM resenas re JOIN clientes c ON c.id = re.cliente_id
                    WHERE re.producto_id = $1 AND re.id <> $2 ORDER BY re.fecha DESC LIMIT 5`, [re.producto_id, re.id]),
        pool.query(`SELECT re.id, re.calificacion, re.fecha, p.nombre AS producto_nombre FROM resenas re JOIN productos p ON p.id = re.producto_id
                    WHERE re.cliente_id = $1 AND re.id <> $2 ORDER BY re.fecha DESC LIMIT 5`, [re.cliente_id, re.id]),
        pool.query(`SELECT r.id, r.folio, r.estado FROM reclamos_garantia r JOIN garantias g ON g.id = r.garantia_id
                    WHERE r.cliente_id = $1 AND g.producto_id = $2 ORDER BY r.fecha DESC LIMIT 3`, [re.cliente_id, re.producto_id]),
    ]);
    const d = prod.rows[0];
    res.json({ ...re, compra: compra.rows[0] || null,
        producto_stats: { promedio: Number(d.promedio) || 0, total: d.total, distribucion: { 5: d.e5, 4: d.e4, 3: d.e3, 2: d.e2, 1: d.e1 } },
        otras_del_producto: otrasProd.rows, otras_del_cliente: otrasCli.rows, reclamos: recl.rows });
}));

// Responder públicamente (se ve debajo de la reseña en la tienda) u ocultarla.
app.put('/api/admin/resenas/:id', asyncRoute(async (req, res) => {
    const re = (await pool.query('SELECT re.*, c.correo, c.nombre AS cliente_nombre, p.nombre AS producto FROM resenas re JOIN clientes c ON c.id = re.cliente_id JOIN productos p ON p.id = re.producto_id WHERE re.id = $1', [req.params.id])).rows[0];
    if (!re) return res.status(404).json({ message: 'Reseña no encontrada' });
    if (req.body.respuesta !== undefined) {
        const txt = String(req.body.respuesta || '').trim().slice(0, 1500);
        await pool.query(`UPDATE resenas SET respuesta = $2::text, respuesta_fecha = CASE WHEN $2::text IS NULL THEN NULL ELSE CURRENT_TIMESTAMP END, respuesta_por = $3 WHERE id = $1`,
            [re.id, txt || null, txt ? req.usuario.id : null]);
        if (txt && !re.respuesta && re.correo) {
            await enviarCorreo(pool, { para: re.correo, tipo: 'resena', cliente_id: re.cliente_id,
                asunto: `Kozmok respondió tu reseña de ${re.producto}`,
                cuerpo: `Hola ${re.cliente_nombre}:\n\nGracias por tu opinión sobre ${re.producto}. El equipo de Kozmok te respondió:\n\n${txt}`,
                boton: { texto: 'Ver mis reseñas', url: `${urlPublica(req)}/resenas.html` } });
        }
        await auditar(pool, req, { accion: 'resena_respuesta', entidad: 'resena', entidad_id: re.id, antes: { respuesta: re.respuesta }, despues: { respuesta: txt || null } });
        return res.json({ message: txt ? 'Respuesta publicada' : 'Respuesta eliminada' });
    }
    if (req.body.oculta !== undefined) {
        const oculta = !!req.body.oculta;
        const motivo = String(req.body.motivo || '').trim().slice(0, 300);
        if (oculta && motivo.length < 5) return res.status(400).json({ message: 'Escribe por qué se oculta (queda en la auditoría)' });
        await pool.query('UPDATE resenas SET oculta = $2 WHERE id = $1', [re.id, oculta]);
        await auditar(pool, req, { accion: oculta ? 'resena_oculta' : 'resena_visible', entidad: 'resena', entidad_id: re.id, motivo: motivo || null });
        return res.json({ message: oculta ? 'Reseña oculta: ya no se ve en la tienda ni cuenta en el promedio' : 'Reseña visible otra vez' });
    }
    res.status(400).json({ message: 'Nada que actualizar' });
}));

// =========================================================
// ADMIN: TICKETS DE SOPORTE
// =========================================================
app.get('/api/admin/tickets', asyncRoute(async (req, res) => {
    const { estado, prioridad } = req.query;
    const cond = [];
    const values = [];
    let i = 1;
    if (estado && estado !== 'Todos') { cond.push(`t.estado = $${i++}`); values.push(estado); }
    if (prioridad && prioridad !== 'Todas') { cond.push(`t.prioridad = $${i++}`); values.push(prioridad); }
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const rows = await pool.query(
        `SELECT t.*, c.nombre AS cliente_nombre, c.correo AS cliente_correo,
                (SELECT COUNT(*) FROM ticket_mensajes m WHERE m.ticket_id = t.id) AS mensajes,
                u.nombre AS asignado_nombre, pe.numero_orden
         FROM tickets t
         JOIN clientes c ON t.cliente_id = c.id
         LEFT JOIN usuarios u ON t.asignado_a = u.id
         LEFT JOIN pedidos pe ON pe.id = t.pedido_id
         ${where}
         ORDER BY CASE t.estado WHEN 'abierto' THEN 0 WHEN 'en_proceso' THEN 1 ELSE 2 END,
                  CASE t.prioridad WHEN 'alta' THEN 0 WHEN 'media' THEN 1 ELSE 2 END,
                  t.fecha_actualizacion DESC`,
        values
    );
    const counts = await pool.query(`
        SELECT COUNT(*) FILTER (WHERE estado = 'abierto')    AS abiertos,
               COUNT(*) FILTER (WHERE estado = 'en_proceso') AS en_proceso,
               COUNT(*) FILTER (WHERE estado = 'resuelto')   AS resueltos,
               COUNT(*) FILTER (WHERE estado = 'cerrado')    AS cerrados
        FROM tickets`);
    res.json({ conteos: counts.rows[0], tickets: rows.rows });
}));

app.get('/api/admin/tickets/:id', asyncRoute(async (req, res) => {
    const t = await pool.query(
        `SELECT t.*, c.nombre AS cliente_nombre, c.correo AS cliente_correo, c.telefono AS cliente_telefono,
                p.numero_orden, p.estado AS pedido_estado, p.total AS pedido_total, p.fecha_pedido, cu.codigo AS cupon_codigo
         FROM tickets t JOIN clientes c ON t.cliente_id = c.id LEFT JOIN pedidos p ON p.id = t.pedido_id
         LEFT JOIN cupones cu ON cu.id = t.cupon_id WHERE t.id = $1`,
        [req.params.id]
    );
    if (t.rows.length === 0) return res.status(404).json({ message: 'Ticket no encontrado' });
    // Historial: de qué ticket es seguimiento y qué seguimientos tiene.
    const [origen, seguimientos] = await Promise.all([
        t.rows[0].ticket_origen_id ? pool.query('SELECT id, folio, estado FROM tickets WHERE id = $1', [t.rows[0].ticket_origen_id]) : { rows: [] },
        pool.query('SELECT id, folio, estado, fecha_creacion FROM tickets WHERE ticket_origen_id = $1 ORDER BY id', [t.rows[0].id]),
    ]);
    const sol = await pool.query(`SELECT s.*, u.nombre AS usuario_nombre, n.folio AS ticket_nuevo_folio FROM seguimiento_solicitudes s
        LEFT JOIN usuarios u ON u.id = s.usuario_id LEFT JOIN tickets n ON n.id = s.ticket_nuevo_id WHERE s.ticket_id = $1 ORDER BY s.id`, [t.rows[0].id]);
    res.json({ ...t.rows[0], origen: origen.rows[0] || null, seguimientos: seguimientos.rows, solicitudes: sol.rows, max_rechazos: SEG_MAX_RECHAZOS,
        motivos_cierre: MOTIVOS_CIERRE, cerrado_por_nombre: t.rows[0].cerrado_por ? ((await pool.query('SELECT nombre FROM usuarios WHERE id = $1', [t.rows[0].cerrado_por])).rows[0] || {}).nombre : null,
        mensajes: await hiloTicket(t.rows[0].id) });
}));
app.get('/api/admin/tickets/:id/fotos/:fotoId', asyncRoute(async (req, res) => {
    enviarFoto(res, (await pool.query('SELECT tipo, datos FROM ticket_adjuntos WHERE id = $1 AND ticket_id = $2',
        [Number(req.params.fotoId) || 0, req.params.id])).rows[0]);
}));

app.post('/api/admin/tickets/:id/mensajes', asyncRoute(async (req, res) => {
    let fotos;
    try { fotos = leerFotos(req.body.fotos); } catch (e) { return res.status(e.status || 400).json({ message: e.message }); }
    const mensaje = String(req.body.mensaje || '').trim().slice(0, 4000);
    if (!mensaje && !fotos.length) return res.status(400).json({ message: 'Escribe un mensaje o agrega una foto' });
    if (Sensible.pideDatoSensible(mensaje)) return res.status(400).json({ message: MSG_DATO_SENSIBLE });
    const ok = await responderTicket(req.params.id, req.usuario.id, mensaje, null, fotos);
    if (!ok) return res.status(404).json({ message: 'Ticket no encontrado' });
    res.status(201).json({ message: 'Respuesta enviada' });
}));

// Aprobar una solicitud de seguimiento: se crea el ticket ligado, que hereda
// asunto, categoría, pedido, cupón y prioridad; su primer mensaje es lo que
// escribió el cliente, con sus fotos.
app.post('/api/admin/tickets/:id/solicitudes/:solId/aprobar', asyncRoute(async (req, res) => {
    const s = (await pool.query(`SELECT s.* FROM seguimiento_solicitudes s WHERE s.id = $1 AND s.ticket_id = $2`, [req.params.solId, req.params.id])).rows[0];
    if (!s) return res.status(404).json({ message: 'Solicitud no encontrada' });
    if (s.estado !== 'pendiente') return res.status(409).json({ message: `Esta solicitud ya fue ${s.estado}.` });
    const o = (await pool.query('SELECT * FROM tickets WHERE id = $1', [s.ticket_id])).rows[0];
    const base = String(o.asunto).replace(/^Seguimiento a TK-\d+: /, '');
    const fotos = s.mensaje_id ? (await pool.query('SELECT nombre, tipo, datos, tamano FROM ticket_adjuntos WHERE mensaje_id = $1 ORDER BY id', [s.mensaje_id])).rows : [];
    // Se marca primero (si dos personas aprueban a la vez, solo una crea el ticket).
    const toma = await pool.query("UPDATE seguimiento_solicitudes SET estado = 'aprobada', usuario_id = $2, fecha_resuelta = CURRENT_TIMESTAMP WHERE id = $1 AND estado = 'pendiente' RETURNING id", [s.id, req.usuario.id]);
    if (!toma.rows.length) return res.status(409).json({ message: 'Alguien más ya resolvió esta solicitud.' });
    const nuevo = await crearTicket(o.cliente_id, { asunto: `Seguimiento a ${o.folio}: ${base}`.slice(0, 160), categoria: o.categoria, descripcion: s.mensaje,
        pedido_id: o.pedido_id, cupon_id: o.cupon_id }, { fotos });
    const ORD = { baja: 0, media: 1, alta: 2 };
    await pool.query(`UPDATE tickets SET ticket_origen_id = $2, prioridad = CASE WHEN $3 > (CASE prioridad WHEN 'alta' THEN 2 WHEN 'media' THEN 1 ELSE 0 END) THEN $4 ELSE prioridad END,
                      navegador = $5, dispositivo = $6 WHERE id = $1`, [nuevo.id, o.id, ORD[o.prioridad] || 0, o.prioridad, o.navegador, o.dispositivo]);
    await pool.query('UPDATE seguimiento_solicitudes SET ticket_nuevo_id = $2 WHERE id = $1', [s.id, nuevo.id]);
    const nota = String(req.body.nota || '').trim().slice(0, 1000);
    const texto = `Abrimos el seguimiento ${nuevo.folio} para revisar lo que nos contaste.${nota ? ' ' + nota : ''}`;
    await pool.query(`INSERT INTO ticket_mensajes (ticket_id, autor, usuario_id, mensaje) VALUES ($1, 'equipo', $2, $3)`, [o.id, req.usuario.id, texto]);
    await pool.query('UPDATE tickets SET fecha_actualizacion = CURRENT_TIMESTAMP WHERE id = $1', [o.id]);
    avisarClienteTicket(nuevo.id, { texto }).catch(() => null);
    await auditar(pool, req, { accion: 'seguimiento_aprobado', entidad: 'tickets', entidad_id: o.id, despues: { solicitud: s.id, ticket_nuevo: nuevo.folio } }).catch(() => null);
    res.json({ message: `Seguimiento ${nuevo.folio} creado`, ticket: { id: nuevo.id, folio: nuevo.folio } });
}));
// Rechazar: el motivo es obligatorio y el cliente lo ve en su ticket y por correo.
app.post('/api/admin/tickets/:id/solicitudes/:solId/rechazar', asyncRoute(async (req, res) => {
    const motivo = Sensible.enmascararSensible(String(req.body.motivo || '').trim().slice(0, 1000)).texto;
    if (motivo.length < 10) return res.status(400).json({ message: 'Explica al cliente por qué no se abre el seguimiento (al menos una frase).' });
    const s = (await pool.query("UPDATE seguimiento_solicitudes SET estado = 'rechazada', motivo = $3, usuario_id = $4, fecha_resuelta = CURRENT_TIMESTAMP WHERE id = $1 AND ticket_id = $2 AND estado = 'pendiente' RETURNING *",
        [req.params.solId, req.params.id, motivo, req.usuario.id])).rows[0];
    if (!s) return res.status(409).json({ message: 'La solicitud no existe o ya se resolvió.' });
    const texto = `No abrimos el seguimiento. Motivo: ${motivo}`;
    await pool.query(`INSERT INTO ticket_mensajes (ticket_id, autor, usuario_id, mensaje) VALUES ($1, 'equipo', $2, $3)`, [s.ticket_id, req.usuario.id, texto]);
    await pool.query('UPDATE tickets SET fecha_actualizacion = CURRENT_TIMESTAMP WHERE id = $1', [s.ticket_id]);
    avisarClienteTicket(s.ticket_id, { texto }).catch(() => null);
    await auditar(pool, req, { accion: 'seguimiento_rechazado', entidad: 'tickets', entidad_id: s.ticket_id, despues: { solicitud: s.id }, motivo }).catch(() => null);
    res.json({ message: 'Solicitud rechazada; el cliente verá el motivo.' });
}));

app.put('/api/admin/tickets/:id', asyncRoute(async (req, res) => {
    const { estado, prioridad, asignado_a } = req.body;
    // Ligar (o quitar con 0) el pedido del caso: solo pedidos del mismo cliente.
    if (req.body.pedido_id !== undefined) {
        const t = (await pool.query('SELECT cliente_id FROM tickets WHERE id = $1', [req.params.id])).rows[0];
        if (!t) return res.status(404).json({ message: 'Ticket no encontrado' });
        const pid = Number(req.body.pedido_id) || 0;
        if (pid) {
            const p = await pool.query('SELECT 1 FROM pedidos WHERE id = $1 AND cliente_id = $2', [pid, t.cliente_id]);
            if (!p.rows.length) return res.status(400).json({ message: 'Ese pedido no es de este cliente' });
        }
        await pool.query('UPDATE tickets SET pedido_id = $1 WHERE id = $2', [pid || null, req.params.id]);
        if (estado === undefined && prioridad === undefined && asignado_a === undefined) {
            return res.json({ message: pid ? 'Pedido ligado al ticket' : 'Se quitó el pedido del ticket' });
        }
    }
    const est = ['abierto', 'en_proceso', 'resuelto', 'cerrado'];
    const pri = ['baja', 'media', 'alta'];
    // Cerrar pide el motivo: el cliente lo ve en su ticket y por correo.
    const previo = (await pool.query('SELECT estado FROM tickets WHERE id = $1', [req.params.id])).rows[0];
    if (!previo) return res.status(404).json({ message: 'Ticket no encontrado' });
    let motivoCierre = null;
    if (estado === 'cerrado' && previo.estado !== 'cerrado') {
        const clave = String(req.body.motivo_cierre || '');
        const nota = Sensible.enmascararSensible(String(req.body.nota_cierre || '').trim().slice(0, 800)).texto;
        if (!MOTIVOS_CIERRE[clave]) return res.status(400).json({ message: 'Elige el motivo del cierre: el cliente lo verá.', falta_motivo: true });
        if (clave === 'otro' && nota.length < 10) return res.status(400).json({ message: 'Con "Otro motivo", escribe la explicación para el cliente.', falta_motivo: true });
        motivoCierre = MOTIVOS_CIERRE[clave] + (nota ? `. ${nota}` : '.');
        if (clave === 'otro') motivoCierre = nota;
    }
    const r = await pool.query(
        `UPDATE tickets t SET
            estado    = COALESCE($1, estado),
            prioridad = COALESCE($2, prioridad),
            asignado_a = COALESCE($3, asignado_a),
            -- Si se reabre, la pregunta "¿Quedó resuelto?" vuelve a salir.
            confirmacion = CASE WHEN COALESCE($1, t.estado) IN ('abierto','en_proceso') THEN NULL ELSE t.confirmacion END,
            -- Al cerrar se guarda el motivo; al reabrir se borra.
            motivo_cierre = CASE WHEN $5::text IS NOT NULL THEN $5 WHEN COALESCE($1, t.estado) <> 'cerrado' THEN NULL ELSE t.motivo_cierre END,
            fecha_cierre  = CASE WHEN $5::text IS NOT NULL THEN CURRENT_TIMESTAMP WHEN COALESCE($1, t.estado) <> 'cerrado' THEN NULL ELSE t.fecha_cierre END,
            cerrado_por   = CASE WHEN $5::text IS NOT NULL THEN $6 WHEN COALESCE($1, t.estado) <> 'cerrado' THEN NULL ELSE t.cerrado_por END,
            fecha_actualizacion = CURRENT_TIMESTAMP
         FROM (SELECT estado AS antes FROM tickets WHERE id = $4) a
         WHERE t.id = $4 RETURNING t.*, a.antes`,
        [est.includes(estado) ? estado : null, pri.includes(prioridad) ? prioridad : null,
            asignado_a || null, req.params.id, motivoCierre, req.usuario.id]
    );
    if (r.rows.length === 0) return res.status(404).json({ message: 'Ticket no encontrado' });
    // Al marcarlo resuelto, el cliente se entera por correo.
    if (r.rows[0].estado === 'resuelto' && r.rows[0].antes !== 'resuelto') avisarClienteTicket(r.rows[0].id, { resuelto: true });
    // Al cerrarlo: el motivo queda en el hilo y le llega por correo.
    if (motivoCierre) {
        const texto = `Cerramos tu ticket. Motivo: ${motivoCierre}`;
        await pool.query(`INSERT INTO ticket_mensajes (ticket_id, autor, usuario_id, mensaje) VALUES ($1, 'equipo', $2, $3)`, [r.rows[0].id, req.usuario.id, texto]);
        avisarClienteTicket(r.rows[0].id, { texto }).catch(() => null);
    }
    res.json({ message: 'Ticket actualizado', ticket: r.rows[0] });
}));

// ---------------------------------------------------------
// DIAGNÓSTICO DE SOLO LECTURA (adaptado de la rama de Gael)
// Revisa la cuenta del cliente del ticket: acceso (bloqueos, intentos,
// sesiones), correos recientes, carrito contra el catálogo, pedidos y
// pagos (posible cobro doble), eventos de seguridad, folios de error que
// mencione y si otros clientes reportaron algo parecido. No cambia nada.
// Datos mínimos: sin contraseñas, tokens ni IP completas.
// ---------------------------------------------------------
const ipParcial = (ip) => (ip ? String(ip).replace(/^::ffff:/, '').replace(/(\d+\.\d+)\.\d+\.\d+$/, '$1.x.x').replace(/([0-9a-f]+:[0-9a-f]+):.*$/i, '$1:…') : null);
const pesosMX = (n) => `$${Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fechaMX = (f) => new Date(f).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
app.get('/api/admin/tickets/:id/diagnostico', asyncRoute(async (req, res) => {
    const t = (await pool.query('SELECT * FROM tickets WHERE id = $1', [req.params.id])).rows[0];
    if (!t) return res.status(404).json({ message: 'Ticket no encontrado' });
    const pruebas = [];
    const prueba = (area, nombre, resultado, detalle) => pruebas.push({ area, nombre, resultado, detalle });

    // --- Cuenta y acceso ---
    const c = (await pool.query(
        'SELECT nombre, correo, estado_cliente, correo_verificado, password_debil, dosf_metodo FROM clientes WHERE id = $1', [t.cliente_id])).rows[0];
    if (!c) return res.json({ pruebas: [{ area: 'Cuenta', nombre: 'Cliente', resultado: 'alerta', detalle: 'El cliente ya no existe' }] });
    prueba('Acceso', 'Cuenta activa', c.estado_cliente === 'activo' ? 'ok' : 'alerta', c.estado_cliente === 'activo' ? 'Activa' : 'La cuenta está inactiva: no puede iniciar sesión');
    prueba('Acceso', 'Correo confirmado', c.correo_verificado ? 'ok' : 'alerta', c.correo_verificado ? 'Confirmado' : 'Sin confirmar: no puede comprar hasta escribir el código (en su ficha se puede marcar como confirmado)');
    if (c.password_debil) prueba('Acceso', 'Contraseña según las reglas', 'info', 'Su contraseña es de antes de las reglas actuales: se le pide cambiarla al entrar');
    prueba('Acceso', 'Verificación en dos pasos', 'info', c.dosf_metodo ? `Activa (${c.dosf_metodo === 'app' ? 'app autenticadora' : 'código por correo'})` : 'No la usa');
    const correoN = seg.normalizarCorreo(c.correo);
    const [bloq, intentos, sesiones, cerradas] = await Promise.all([
        pool.query(`SELECT motivo, hasta FROM bloqueos WHERE tipo = 'cuenta' AND valor = $1 AND levantado IS NULL AND hasta > CURRENT_TIMESTAMP ORDER BY hasta DESC LIMIT 1`, [`cliente:${correoN}`]),
        pool.query(`SELECT COUNT(*) FILTER (WHERE NOT exito)::int AS fallidos, MAX(fecha) FILTER (WHERE exito) AS ultimo_ok
                    FROM intentos_login WHERE tipo = 'cliente' AND correo = $1 AND fecha > CURRENT_TIMESTAMP - INTERVAL '24 hours'`, [correoN]),
        pool.query(`SELECT COUNT(*)::int AS n FROM sesiones WHERE cliente_id = $1 AND revocada IS NULL AND expira > CURRENT_TIMESTAMP`, [t.cliente_id]),
        pool.query(`SELECT motivo_revocacion AS motivo, revocada AS fecha FROM sesiones WHERE cliente_id = $1 AND revocada IS NOT NULL ORDER BY revocada DESC LIMIT 5`, [t.cliente_id]),
    ]);
    const b = bloq.rows[0];
    prueba('Acceso', 'Sin bloqueo por intentos fallidos', b ? 'alerta' : 'ok',
        b ? `Bloqueada hasta ${fechaMX(b.hasta)} (${b.motivo}). Se levanta en Seguridad → Bloqueos o con "¿Olvidaste tu contraseña?"` : 'Sin bloqueos activos');
    const it = intentos.rows[0];
    prueba('Acceso', 'Intentos fallidos en 24 h', it.fallidos >= 3 ? 'alerta' : 'ok',
        `${it.fallidos} fallido(s)${it.ultimo_ok ? ` · último acceso correcto ${fechaMX(it.ultimo_ok)}` : ' · sin accesos correctos en 24 h'}`);
    prueba('Acceso', 'Sesiones abiertas', 'info', `${sesiones.rows[0].n} sesión(es) activa(s)`);
    const inesperadas = cerradas.rows.filter((x) => !/^(cerró sesión|cerrada por el cliente|cambio de contraseña|contraseña restablecida)$/i.test(x.motivo || ''));
    if (inesperadas.length) prueba('Acceso', 'Sesiones que se cerraron solas', 'info', inesperadas.map((x) => `${x.motivo || 'sin motivo'} (${fechaMX(x.fecha)})`).join('; '));

    // --- Correos ---
    const correos = (await pool.query(
        `SELECT tipo, asunto, estado, error, fecha FROM correos_salida WHERE LOWER(para) = LOWER($1) ORDER BY id DESC LIMIT 8`, [c.correo])).rows;
    const fallidos = correos.filter((x) => x.estado === 'error');
    prueba('Correos', 'Correos recientes entregados', fallidos.length ? 'alerta' : correos.length ? 'ok' : 'info',
        correos.length ? (fallidos.length ? `${fallidos.length} con error: ${fallidos[0].error || 'sin detalle'} (se reenvían desde Seguridad → Correos enviados)` : `${correos.length} correo(s) recientes sin error`) : 'No hay correos recientes para esta cuenta');
    if (!correo.configurado()) prueba('Correos', 'Gmail configurado', 'alerta', 'El servidor no tiene Gmail configurado: los correos solo se guardan en el panel');

    // --- Carrito contra el catálogo ---
    const car = (await pool.query(
        `SELECT d.cantidad, d.precio_unitario, p.nombre, p.precio, p.stock, p.activo
           FROM carrito ca JOIN carrito_detalle d ON d.carrito_id = ca.id JOIN productos p ON p.id = d.producto_id
          WHERE ca.cliente_id = $1 ORDER BY d.id`, [t.cliente_id])).rows;
    const raros = car.filter((x) => !x.activo || Number(x.stock) < Number(x.cantidad));
    prueba('Carrito', 'Productos con existencia', raros.length ? 'alerta' : car.length ? 'ok' : 'info',
        car.length ? (raros.length ? raros.map((x) => `${x.nombre}: ${!x.activo ? 'ya no está a la venta' : `pide ${x.cantidad}, hay ${x.stock}`}`).join('; ') : `${car.length} producto(s) con existencia suficiente`) : 'El carrito está vacío');

    // --- Pedidos y pagos ---
    const ped = (await pool.query(
        `SELECT p.numero_orden, p.estado, p.pago_estado, p.total, pg.estado AS pago, pg.fecha_pago
           FROM pedidos p LEFT JOIN pagos pg ON pg.pedido_id = p.id WHERE p.cliente_id = $1 AND NOT COALESCE(p.regresado_carrito, FALSE)
          ORDER BY p.id DESC LIMIT 8`, [t.cliente_id])).rows;
    const pagados = ped.filter((p) => p.pago === 'pagado' && p.fecha_pago);
    const dobles = pagados.filter((a, i) => pagados.some((x, j) => j !== i && Number(a.total) === Number(x.total)
        && Math.abs(new Date(a.fecha_pago) - new Date(x.fecha_pago)) < 30 * 60000));
    prueba('Pagos', 'Sin cobros duplicados', dobles.length ? 'alerta' : 'ok',
        dobles.length ? `Posible cobro doble: ${dobles.map((p) => p.numero_orden).join(' y ')} (mismo monto en menos de 30 min). Revísalo en Pagos antes de reembolsar.` : 'No hay dos cobros iguales seguidos');
    const pend = ped.filter((p) => p.pago_estado !== 'pagado' && p.estado !== 'cancelado');
    if (pend.length) prueba('Pagos', 'Pedidos sin pagar', 'info', pend.map((p) => `${p.numero_orden} (${pesosMX(p.total)})`).join('; '));

    // --- Seguridad ---
    const ev = (await pool.query(
        `SELECT tipo, severidad, fecha, ip FROM eventos_seguridad WHERE cliente_id = $1 AND severidad IN ('alta','media')
          ORDER BY id DESC LIMIT 5`, [t.cliente_id])).rows;
    prueba('Seguridad', 'Eventos de seguridad', ev.length ? 'alerta' : 'ok',
        ev.length ? ev.map((e) => `${e.tipo.replace(/_/g, ' ')} (${e.severidad}, ${fechaMX(e.fecha)}${e.ip ? ', IP ' + ipParcial(e.ip) : ''})`).join('; ') + '. Si parece acceso de otra persona, no borres nada y avísale al administrador.'
            : 'Sin eventos de severidad media o alta');

    // --- Folios de error que mencione el cliente ---
    const textos = (await pool.query(`SELECT string_agg(mensaje, ' ') AS t FROM ticket_mensajes WHERE ticket_id = $1 AND autor = 'cliente'`, [t.id])).rows[0].t || '';
    const folios = [...new Set(`${t.asunto} ${textos}`.toUpperCase().match(/\b[0-9A-F]{6}\b/g) || [])].slice(0, 5);
    if (folios.length) {
        const er = (await pool.query('SELECT folio, metodo, ruta, mensaje, fecha FROM errores_servidor WHERE folio = ANY($1) ORDER BY id DESC LIMIT 5', [folios])).rows;
        prueba('Errores', `Folio de error ${folios.join(', ')}`, er.length ? 'alerta' : 'info',
            er.length ? er.map((e) => `${fechaMX(e.fecha)} · ${e.metodo} ${e.ruta}: ${e.mensaje}`).join('; ') : 'No hay errores del servidor con ese folio');
    }

    // --- ¿Le pasa a más clientes? ---
    const sim = (await pool.query(
        `SELECT COUNT(DISTINCT cliente_id)::int AS n FROM tickets WHERE categoria = $1 AND id <> $2 AND cliente_id <> $3
            AND fecha_creacion > CURRENT_TIMESTAMP - INTERVAL '2 hours'`, [t.categoria, t.id, t.cliente_id])).rows[0].n;
    prueba('Alcance', 'Tickets parecidos (2 h)', sim >= 3 ? 'alerta' : 'info',
        sim ? `${sim} cliente(s) más abrieron un ticket del mismo tema${sim >= 3 ? ': puede ser una falla general' : ''}` : 'Nadie más lo ha reportado: parece un caso individual');
    const errHora = (await pool.query(`SELECT COUNT(*)::int AS n FROM errores_servidor WHERE fecha > CURRENT_TIMESTAMP - INTERVAL '1 hour'`)).rows[0].n;
    prueba('Errores', 'Errores del servidor en la última hora', errHora ? 'alerta' : 'ok', errHora ? `${errHora} error(es) en toda la tienda` : 'Ninguno');

    res.set('Cache-Control', 'no-store');
    res.json({ pruebas, revisado: new Date() });
}));

// =========================================================
// ADMIN: CENTRO DE SOPORTE
// Pantalla de inicio del rol Soporte: lo pendiente de tickets, reclamos de
// garantía, devoluciones y reseñas en una sola bandeja, ordenada por quién
// debe dar el siguiente paso (nosotros primero), prioridad y antigüedad.
// =========================================================
const PRIO_ORDEN = { alta: 0, media: 1, baja: 2 };
app.get('/api/admin/soporte/resumen', asyncRoute(async (req, res) => {
    const [tk, rc, dv, rs, tkLista, rcLista, dvLista, rsLista, solLista] = await Promise.all([
        pool.query(`
            SELECT COUNT(*) FILTER (WHERE t.estado = 'abierto')::int AS abiertos,
                   COUNT(*) FILTER (WHERE t.estado = 'en_proceso')::int AS en_proceso,
                   COUNT(*) FILTER (WHERE t.estado IN ('abierto','en_proceso') AND COALESCE(u.autor, 'cliente') = 'cliente')::int AS sin_respuesta,
                   COUNT(*) FILTER (WHERE t.estado IN ('abierto','en_proceso') AND t.prioridad = 'alta')::int AS alta,
                   COUNT(*) FILTER (WHERE t.estado IN ('resuelto','cerrado') AND t.fecha_actualizacion > CURRENT_TIMESTAMP - INTERVAL '7 days')::int AS resueltos_7d,
                   ROUND(AVG(GREATEST(0, EXTRACT(EPOCH FROM (p.fecha - t.fecha_creacion))) / 3600)
                         FILTER (WHERE t.fecha_creacion > CURRENT_TIMESTAMP - INTERVAL '30 days'), 1) AS primera_respuesta_h
            FROM tickets t
            LEFT JOIN LATERAL (SELECT autor FROM ticket_mensajes WHERE ticket_id = t.id ORDER BY fecha DESC, id DESC LIMIT 1) u ON TRUE
            LEFT JOIN LATERAL (SELECT fecha FROM ticket_mensajes WHERE ticket_id = t.id AND autor = 'equipo' ORDER BY fecha, id LIMIT 1) p ON TRUE`),
        pool.query(`
            SELECT COUNT(*)::int AS activos,
                   COUNT(*) FILTER (WHERE COALESCE(u.autor, 'cliente') = 'cliente')::int AS esperando
            FROM reclamos_garantia r
            LEFT JOIN LATERAL (SELECT autor FROM reclamo_mensajes WHERE reclamo_id = r.id AND NOT interno ORDER BY fecha DESC, id DESC LIMIT 1) u ON TRUE
            WHERE r.estado IN ${SQL_ABIERTOS}`),
        pool.query(`
            SELECT COUNT(*) FILTER (WHERE estado = 'solicitada')::int AS por_revisar,
                   COUNT(*) FILTER (WHERE estado = 'aprobada')::int AS por_recibir,
                   COUNT(*) FILTER (WHERE estado = 'recibida')::int AS por_cerrar
            FROM devoluciones`),
        pool.query(`
            SELECT COUNT(*) FILTER (WHERE respuesta IS NULL AND NOT oculta)::int AS sin_respuesta,
                   COUNT(*) FILTER (WHERE respuesta IS NULL AND NOT oculta AND calificacion <= 2)::int AS criticas
            FROM resenas`),
        pool.query(`
            SELECT t.id, t.folio, t.asunto, t.estado, t.prioridad, t.categoria, t.cliente_id, c.nombre AS cliente_nombre,
                   pe.numero_orden, COALESCE(u.autor, 'cliente') AS ultimo_autor, COALESCE(u.fecha, t.fecha_creacion) AS desde
            FROM tickets t JOIN clientes c ON c.id = t.cliente_id
            LEFT JOIN pedidos pe ON pe.id = t.pedido_id
            LEFT JOIN LATERAL (SELECT autor, fecha FROM ticket_mensajes WHERE ticket_id = t.id ORDER BY fecha DESC, id DESC LIMIT 1) u ON TRUE
            WHERE t.estado IN ('abierto','en_proceso')`),
        pool.query(`
            SELECT r.id, r.folio, r.estado, r.cliente_id, c.nombre AS cliente_nombre, pr.nombre AS producto,
                   COALESCE(u.autor, 'cliente') AS ultimo_autor, COALESCE(u.fecha, r.fecha) AS desde
            FROM reclamos_garantia r JOIN clientes c ON c.id = r.cliente_id
            JOIN garantias g ON g.id = r.garantia_id LEFT JOIN productos pr ON pr.id = g.producto_id
            LEFT JOIN LATERAL (SELECT autor, fecha FROM reclamo_mensajes WHERE reclamo_id = r.id AND NOT interno ORDER BY fecha DESC, id DESC LIMIT 1) u ON TRUE
            WHERE r.estado IN ${SQL_ABIERTOS}`),
        pool.query(`
            SELECT d.id, d.folio, d.estado, d.motivo, d.resolucion, d.monto, d.cliente_id, c.nombre AS cliente_nombre, p.numero_orden,
                   COALESCE(d.fecha_recibida, d.fecha_revision, d.fecha) AS desde
            FROM devoluciones d JOIN pedidos p ON p.id = d.pedido_id LEFT JOIN clientes c ON c.id = d.cliente_id
            WHERE d.estado IN ('solicitada','aprobada','recibida')`),
        pool.query(`
            SELECT re.id, re.calificacion, re.comentario, re.fecha AS desde, re.cliente_id, c.nombre AS cliente_nombre, p.nombre AS producto
            FROM resenas re JOIN clientes c ON c.id = re.cliente_id JOIN productos p ON p.id = re.producto_id
            WHERE re.respuesta IS NULL AND NOT re.oculta AND re.calificacion <= 3
            ORDER BY re.fecha DESC LIMIT 30`),
        pool.query(`
            SELECT s.id, s.mensaje, s.fecha AS desde, t.id AS ticket_id, t.folio, t.asunto, t.prioridad, t.cliente_id, c.nombre AS cliente_nombre
            FROM seguimiento_solicitudes s JOIN tickets t ON t.id = s.ticket_id JOIN clientes c ON c.id = t.cliente_id
            WHERE s.estado = 'pendiente'`),
    ]);
    const EST_REC = { recibido: 'Recibido', diagnostico: 'En diagnóstico', reparacion: 'En reparación', reemplazo: 'Reemplazo en proceso', listo: 'Listo para entregar' };
    const EST_DEV = { solicitada: 'Por revisar', aprobada: 'Esperando el producto', recibida: 'Recibida: falta reembolso o cambio' };
    const bandeja = [
        ...tkLista.rows.map((t) => ({
            tipo: 'ticket', id: t.id, folio: t.folio, titulo: t.asunto,
            detalle: [t.categoria, t.numero_orden].filter(Boolean).join(' · '),
            cliente_id: t.cliente_id, cliente_nombre: t.cliente_nombre,
            estado: t.estado === 'abierto' ? 'Abierto' : 'En proceso', prioridad: t.prioridad,
            espera: t.ultimo_autor === 'cliente' ? 'nosotros' : 'cliente', desde: t.desde,
            url: `/admin/soporte.html?ticket=${t.id}`,
        })),
        ...solLista.rows.map((s) => ({
            tipo: 'ticket', id: s.ticket_id, folio: s.folio, titulo: `Solicitud de seguimiento: ${s.asunto}`,
            detalle: String(s.mensaje || '').slice(0, 90),
            cliente_id: s.cliente_id, cliente_nombre: s.cliente_nombre,
            estado: 'Aprobar o rechazar seguimiento', prioridad: s.prioridad,
            espera: 'nosotros', desde: s.desde, solicitud: true,
            url: `/admin/soporte.html?ticket=${s.ticket_id}`,
        })),
        ...rcLista.rows.map((r) => ({
            tipo: 'garantia', id: r.id, folio: r.folio, titulo: `Reclamo de garantía${r.producto ? ': ' + r.producto : ''}`, detalle: '',
            cliente_id: r.cliente_id, cliente_nombre: r.cliente_nombre,
            estado: EST_REC[r.estado] || r.estado, prioridad: r.estado === 'listo' ? 'baja' : 'media',
            espera: r.ultimo_autor === 'cliente' ? 'nosotros' : 'cliente', desde: r.desde,
            url: `/admin/garantias.html?reclamo=${r.id}`,
        })),
        ...dvLista.rows.map((d) => ({
            tipo: 'devolucion', id: d.id, folio: d.folio,
            titulo: `Devolución por ${d.resolucion === 'cambio' ? 'cambio' : 'reembolso'}`, detalle: d.numero_orden || '',
            cliente_id: d.cliente_id, cliente_nombre: d.cliente_nombre || 'Cliente eliminado',
            estado: EST_DEV[d.estado], prioridad: d.estado === 'recibida' ? 'alta' : d.estado === 'solicitada' ? 'media' : 'baja',
            espera: d.estado === 'aprobada' ? 'cliente' : 'nosotros', desde: d.desde,
            url: `/admin/devoluciones.html?dev=${d.id}`,
        })),
        ...rsLista.rows.map((r) => ({
            tipo: 'resena', id: r.id, folio: `${r.calificacion}★`, titulo: `Reseña de ${r.producto}`,
            detalle: String(r.comentario || '').slice(0, 90),
            cliente_id: r.cliente_id, cliente_nombre: r.cliente_nombre,
            estado: 'Sin responder', prioridad: r.calificacion <= 2 ? 'media' : 'baja',
            espera: 'nosotros', desde: r.desde,
            url: `/admin/evaluaciones.html?resena=${r.id}`,
        })),
    ].sort((a, b) => (a.espera === 'nosotros' ? 0 : 1) - (b.espera === 'nosotros' ? 0 : 1)
        || PRIO_ORDEN[a.prioridad] - PRIO_ORDEN[b.prioridad]
        || new Date(a.desde) - new Date(b.desde));
    const t = tk.rows[0];
    res.set('Cache-Control', 'no-store');
    res.json({
        tickets: { ...t, primera_respuesta_h: t.primera_respuesta_h == null ? null : Number(t.primera_respuesta_h) },
        garantias: rc.rows[0], devoluciones: dv.rows[0], resenas: rs.rows[0],
        bandeja: bandeja.slice(0, 80), total_bandeja: bandeja.length,
    });
}));

// Buscador del Centro de soporte: por nombre, correo o teléfono del cliente,
// o por folio de ticket, reclamo, devolución o número de pedido.
app.get('/api/admin/soporte/buscar', asyncRoute(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    if (q.length < 2) return res.json({ clientes: [], casos: [], pedidos: [] });
    const like = `%${q}%`;
    const [cl, tk, rc, dv, pe] = await Promise.all([
        pool.query(`
            SELECT c.id, c.nombre, c.correo, c.telefono, c.estado_cliente,
                   (SELECT COUNT(*)::int FROM pedidos p WHERE p.cliente_id = c.id) AS pedidos,
                   (SELECT COUNT(*)::int FROM tickets t WHERE t.cliente_id = c.id AND t.estado IN ('abierto','en_proceso')) AS tickets_abiertos
            FROM clientes c WHERE c.nombre ILIKE $1 OR c.correo ILIKE $1 OR c.telefono ILIKE $1
            ORDER BY c.nombre LIMIT 8`, [like]),
        pool.query(`SELECT t.id, t.folio, t.asunto AS titulo, t.estado, c.nombre AS cliente_nombre FROM tickets t JOIN clientes c ON c.id = t.cliente_id
                    WHERE t.folio ILIKE $1 OR t.asunto ILIKE $1 ORDER BY t.fecha_actualizacion DESC LIMIT 8`, [like]),
        pool.query(`SELECT r.id, r.folio, r.estado, c.nombre AS cliente_nombre FROM reclamos_garantia r JOIN clientes c ON c.id = r.cliente_id
                    JOIN garantias g ON g.id = r.garantia_id WHERE r.folio ILIKE $1 OR g.folio ILIKE $1 ORDER BY r.fecha_actualizacion DESC LIMIT 5`, [like]),
        pool.query(`SELECT d.id, d.folio, d.estado, c.nombre AS cliente_nombre FROM devoluciones d LEFT JOIN clientes c ON c.id = d.cliente_id
                    WHERE d.folio ILIKE $1 ORDER BY d.id DESC LIMIT 5`, [like]),
        pool.query(`SELECT p.id, p.numero_orden, p.estado, p.total, p.fecha_pedido, c.nombre AS cliente_nombre
                    FROM pedidos p LEFT JOIN clientes c ON c.id = p.cliente_id
                    WHERE p.numero_orden ILIKE $1 ORDER BY p.id DESC LIMIT 8`, [like]),
    ]);
    const casos = [
        ...tk.rows.map((x) => ({ tipo: 'ticket', folio: x.folio, titulo: x.titulo, estado: x.estado, cliente_nombre: x.cliente_nombre, url: `/admin/soporte.html?ticket=${x.id}` })),
        ...rc.rows.map((x) => ({ tipo: 'garantia', folio: x.folio, titulo: 'Reclamo de garantía', estado: x.estado, cliente_nombre: x.cliente_nombre, url: `/admin/garantias.html?reclamo=${x.id}` })),
        ...dv.rows.map((x) => ({ tipo: 'devolucion', folio: x.folio, titulo: 'Devolución', estado: x.estado, cliente_nombre: x.cliente_nombre, url: `/admin/devoluciones.html?dev=${x.id}` })),
    ];
    res.set('Cache-Control', 'no-store');
    // Folio de error (6 letras y números) que el usuario vio en pantalla.
    const folioErr = /^[0-9a-f]{6}$/i.test(q) ? (await pool.query(
        `SELECT e.folio, e.metodo, e.ruta, e.mensaje, e.fecha, c.nombre AS cliente_nombre, u.nombre AS usuario_nombre
           FROM errores_servidor e LEFT JOIN clientes c ON c.id = e.cliente_id LEFT JOIN usuarios u ON u.id = e.usuario_id
          WHERE e.folio = $1 ORDER BY e.id DESC LIMIT 5`, [q.toUpperCase()])).rows : [];
    res.json({ clientes: cl.rows, casos, pedidos: pe.rows, errores: folioErr });
}));

// =========================================================
// ADMIN: REPORTES (métricas con rango de fechas)
// =========================================================
app.get('/api/admin/reportes', asyncRoute(async (req, res) => {
    const desde = req.query.desde || null;
    const hasta = req.query.hasta || null;
    const rango = (col) => {
        const parts = [];
        const vals = [];
        let n = 1;
        if (desde) { parts.push(`${col} >= $${n++}`); vals.push(desde); }
        if (hasta) { parts.push(`${col} < ($${n++}::date + 1)`); vals.push(hasta); }
        return { where: parts.length ? 'WHERE ' + parts.join(' AND ') : '', vals };
    };

    const q_cli = pool.query(`
        SELECT COUNT(*) AS total,
               COUNT(*) FILTER (WHERE estado_cliente = 'activo')   AS activos,
               COUNT(*) FILTER (WHERE estado_cliente = 'inactivo') AS inactivos
        FROM clientes`);

    const ri = rango('fecha');
    const q_interTipo = pool.query(
        `SELECT tipo, COUNT(*) AS total FROM interacciones ${ri.where} GROUP BY tipo ORDER BY total DESC`, ri.vals);
    const q_interTotal = pool.query(
        `SELECT COUNT(*) AS total FROM interacciones ${ri.where}`, ri.vals);

    const q_porEtapa = pool.query('SELECT etapa_crm, COUNT(*) AS total FROM clientes GROUP BY etapa_crm');

    const rp = rango('fecha_pedido');
    const q_ventas = pool.query(
        `SELECT COUNT(*) AS pedidos, COALESCE(SUM(total),0) AS ingresos
         FROM pedidos ${rp.where ? rp.where + " AND estado <> 'cancelado'" : "WHERE estado <> 'cancelado'"}`,
        rp.vals);

    const rc = rango('fecha_registro');
    const q_nuevos = pool.query(`SELECT COUNT(*) AS total FROM clientes ${rc.where}`, rc.vals);

    const q_sinInteraccion = pool.query(`
        SELECT COUNT(*) AS total FROM clientes c
        LEFT JOIN metricas_clientes m ON c.id = m.cliente_id
        WHERE COALESCE(m.ultima_interaccion, c.fecha_registro) < CURRENT_TIMESTAMP - INTERVAL '30 days'`);

    const [cli, interTipo, interTotal, porEtapa, ventas, nuevos, sinInteraccion] = await Promise.all([q_cli, q_interTipo, q_interTotal, q_porEtapa, q_ventas, q_nuevos, q_sinInteraccion]);
    res.json({
        rango: { desde, hasta },
        clientes: {
            total: Number(cli.rows[0].total),
            activos: Number(cli.rows[0].activos),
            inactivos: Number(cli.rows[0].inactivos),
            nuevos_periodo: Number(nuevos.rows[0].total),
            sin_interaccion: Number(sinInteraccion.rows[0].total),
        },
        interacciones: {
            total_periodo: Number(interTotal.rows[0].total),
            por_tipo: interTipo.rows,
        },
        clientes_por_etapa: porEtapa.rows,
        ventas: {
            pedidos: Number(ventas.rows[0].pedidos),
            ingresos: Number(ventas.rows[0].ingresos),
        },
    });
}));

// =========================================================
// ADMIN: DASHBOARD / MÉTRICAS CRM
// =========================================================

app.get('/api/admin/dashboard', asyncRoute(async (req, res) => {
    const datos = await enCache('dash', async () => {
    const q_totales = pool.query(`
        SELECT
            COUNT(*) AS total_clientes,
            COUNT(*) FILTER (WHERE estado_cliente = 'activo') AS activos,
            COUNT(*) FILTER (WHERE estado_cliente = 'inactivo') AS inactivos
        FROM clientes
    `);

    const q_interaccionesMes = pool.query(`
        SELECT COUNT(*) AS total FROM interacciones
        WHERE fecha >= DATE_TRUNC('month', CURRENT_DATE)
    `);

    const q_sinInteraccion = pool.query(`
        SELECT c.id, c.nombre, c.correo,
               COALESCE(m.ultima_interaccion, c.fecha_registro) AS ultima_referencia,
               COALESCE(EXTRACT(DAY FROM (CURRENT_TIMESTAMP - COALESCE(m.ultima_interaccion, c.fecha_registro)))::int, 9999) AS dias_sin_contacto
        FROM clientes c
        LEFT JOIN metricas_clientes m ON c.id = m.cliente_id
        WHERE COALESCE(m.ultima_interaccion, c.fecha_registro) < CURRENT_TIMESTAMP - INTERVAL '30 days'
        ORDER BY dias_sin_contacto DESC
        LIMIT 10
    `);

    const q_porEtapa = pool.query(`
        SELECT etapa_crm, COUNT(*) AS total FROM clientes GROUP BY etapa_crm
    `);

    const q_porTipoInteraccion = pool.query(`
        SELECT tipo, COUNT(*) AS total FROM interacciones GROUP BY tipo
    `);

    const q_tickets = pool.query(`
        SELECT
            COUNT(*) FILTER (WHERE estado IN ('abierto', 'en_proceso')) AS activos,
            COUNT(*) FILTER (WHERE estado = 'abierto') AS abiertos
        FROM tickets
    `);

    const [totales, interaccionesMes, sinInteraccion, porEtapa, porTipoInteraccion, tickets] = await Promise.all([q_totales, q_interaccionesMes, q_sinInteraccion, q_porEtapa, q_porTipoInteraccion, q_tickets]);
    return { totales, interaccionesMes, sinInteraccion, porEtapa, porTipoInteraccion, tickets };
    }, 15000);
    const { totales, interaccionesMes, sinInteraccion, porEtapa, porTipoInteraccion, tickets } = datos;
    res.json({
        total_clientes: Number(totales.rows[0].total_clientes),
        activos: Number(totales.rows[0].activos),
        inactivos: Number(totales.rows[0].inactivos),
        interacciones_mes: Number(interaccionesMes.rows[0].total),
        tickets_activos: Number(tickets.rows[0].activos),
        tickets_abiertos: Number(tickets.rows[0].abiertos),
        clientes_sin_interaccion: sinInteraccion.rows,
        clientes_por_etapa: porEtapa.rows,
        interacciones_por_tipo: porTipoInteraccion.rows
    });
}));

app.get('/api/admin/metricas-productos', asyncRoute(async (req, res) => {
    const q_masVendidos = pool.query(`
        SELECT p.id, p.nombre, p.marca, p.stock, p.precio,
               COALESCE(SUM(pi.cantidad) FILTER (WHERE pe.estado <> 'cancelado'), 0) AS unidades_vendidas
        FROM productos p
        LEFT JOIN pedido_items pi ON pi.producto_id = p.id
        LEFT JOIN pedidos pe ON pi.pedido_id = pe.id
        GROUP BY p.id ORDER BY unidades_vendidas DESC LIMIT 10
    `);
    const q_inventarioCritico = pool.query(`
        SELECT p.id, p.nombre, p.marca, p.stock, p.stock_minimo, p.restock,
               pr.nombre AS proveedor_nombre, pr.tiempo_entrega_dias,
               oc.folio AS orden_abierta_folio
        FROM productos p
        LEFT JOIN proveedores pr ON p.proveedor_id = pr.id
        LEFT JOIN LATERAL (
            SELECT folio FROM ordenes_compra
            WHERE producto_id = p.id AND estado IN ('pendiente','en_proceso')
            ORDER BY fecha_creacion DESC LIMIT 1
        ) oc ON true
        WHERE p.stock <= p.stock_minimo AND p.activo = true ORDER BY p.stock ASC
    `);
    const q_stats = pool.query(`
        SELECT COUNT(*) AS total_productos, COALESCE(SUM(stock),0) AS stock_total,
               COUNT(*) FILTER (WHERE stock = 0) AS agotados,
               COUNT(*) FILTER (WHERE stock > 0 AND stock <= stock_minimo) AS criticos
        FROM productos WHERE activo = true
    `);
    const [masVendidos, inventarioCritico, stats] = await Promise.all([q_masVendidos, q_inventarioCritico, q_stats]);
    res.json({ mas_vendidos: masVendidos.rows, inventario_critico: inventarioCritico.rows, stats: stats.rows[0] });
}));

// =========================================================
// ADMIN: ANALÍTICA DEL CHATBOT
// Qué está buscando la gente, con qué presupuesto y cuántas
// consultas se quedaron SIN recomendación (oportunidad de
// inventario / restock).
// =========================================================
app.get('/api/admin/chatbot-consultas', asyncRoute(async (req, res) => {
    const totales = await pool.query(`
        SELECT
            COUNT(*)                                                   AS total,
            COUNT(*) FILTER (WHERE productos_sugeridos IS NULL
                             OR cardinality(productos_sugeridos) = 0)  AS sin_resultado,
            COUNT(*) FILTER (WHERE fecha >= DATE_TRUNC('month', CURRENT_DATE)) AS este_mes,
            ROUND(AVG(presupuesto))                                    AS presupuesto_promedio
        FROM chatbot_consultas
    `);

    const porUso = await pool.query(`
        SELECT COALESCE(uso, '(sin especificar)') AS uso, COUNT(*) AS total
        FROM chatbot_consultas GROUP BY uso ORDER BY total DESC
    `);

    const rangos = await pool.query(`
        SELECT CASE
            WHEN presupuesto IS NULL      THEN '(sin presupuesto)'
            WHEN presupuesto < 10000      THEN 'Menos de $10,000'
            WHEN presupuesto < 20000      THEN '$10,000 - $20,000'
            WHEN presupuesto < 35000      THEN '$20,000 - $35,000'
            ELSE 'Más de $35,000'
        END AS rango, COUNT(*) AS total
        FROM chatbot_consultas GROUP BY rango ORDER BY total DESC
    `);

    const recientes = await pool.query(`
        SELECT ch.id, ch.fecha, ch.uso, ch.presupuesto, ch.categoria, ch.mensaje,
               COALESCE(cardinality(ch.productos_sugeridos), 0) AS num_sugerencias,
               c.nombre AS cliente_nombre
        FROM chatbot_consultas ch
        LEFT JOIN clientes c ON ch.cliente_id = c.id
        ORDER BY ch.fecha DESC LIMIT 60
    `);

    res.json({
        total: Number(totales.rows[0].total),
        sin_resultado: Number(totales.rows[0].sin_resultado),
        este_mes: Number(totales.rows[0].este_mes),
        presupuesto_promedio: Number(totales.rows[0].presupuesto_promedio || 0),
        por_uso: porUso.rows,
        por_rango_presupuesto: rangos.rows,
        recientes: recientes.rows,
    });
}));

// =========================================================
// ADMIN: PRODUCTOS / INVENTARIO
// =========================================================

app.get('/api/admin/productos', asyncRoute(async (req, res) => {
    // ?estrategia=PUSH | PULL  (estrategia logística del producto)
    const estrategia = String(req.query.estrategia || '').toLowerCase();
    const filtro = ['push', 'pull'].includes(estrategia) ? 'WHERE p.restock = $1' : '';
    const result = await pool.query(`
        SELECT p.*, UPPER(p.restock) AS estrategia_logistica,
               c.nombre AS categoria_nombre, pr.nombre AS proveedor_nombre
        FROM productos p
        LEFT JOIN categorias c ON p.categoria_id = c.id
        LEFT JOIN proveedores pr ON p.proveedor_id = pr.id
        ${filtro}
        ORDER BY p.id ASC
    `, filtro ? [estrategia] : []);
    res.json(result.rows);
}));

// Rangos razonables para un producto de la tienda (alta y edición).
const LIMITES_PRODUCTO = {
    precio: { min: 1, max: 5000000, nombre: 'Precio de venta' },
    costo_unitario: { min: 0, max: 5000000, nombre: 'Costo unitario' },
    stock: { min: 0, max: () => Math.min(INV_MAX_MOVIMIENTO, INV_MAX_EXISTENCIA), entero: true, nombre: 'Existencias iniciales' },
    stock_minimo: { min: 0, max: 50, entero: true, nombre: 'Stock mínimo' },
    ram_gb: { min: 1, max: 2048, entero: true, nombre: 'RAM (GB)' },
    peso_kg: { min: 0.01, max: 70, nombre: 'Peso con empaque (kg)' },
    largo_cm: { min: 1, max: 200, nombre: 'Largo de la caja (cm)' },
    ancho_cm: { min: 1, max: 200, nombre: 'Ancho de la caja (cm)' },
    alto_cm: { min: 1, max: 200, nombre: 'Alto de la caja (cm)' },
};
// Peso y medidas de la caja del producto (para cotizar el envío). Solo se
// tocan los que vienen; vacío = sin dato (se usa el típico de su categoría).
const CAMPOS_EMPAQUE = ['peso_kg', 'largo_cm', 'ancho_cm', 'alto_cm'];
async function guardarEmpaque(db, productoId, b) {
    const campos = CAMPOS_EMPAQUE.filter((k) => b[k] !== undefined);
    if (!campos.length) return;
    await db.query(`UPDATE productos SET ${campos.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`,
        [productoId, ...campos.map((k) => (b[k] === '' || b[k] === null ? null : Number(b[k])))]);
}
const LARGOS_PRODUCTO = { nombre: [2, 180], marca: [0, 80], procesador: [0, 120], almacenamiento: [0, 80],
    tarjeta_grafica: [0, 120], pantalla: [0, 80], descripcion: [0, 5000], imagen_url: [0, 1000] };
function validarProducto(b) {
    for (const [k, l] of Object.entries(LIMITES_PRODUCTO)) {
        const v = b[k];
        if (v === undefined || v === null || v === '') continue;
        const n = Number(v), max = typeof l.max === 'function' ? l.max() : l.max;
        if (!Number.isFinite(n)) return `«${l.nombre}» no es un número válido.`;
        if (l.entero && !Number.isInteger(n)) return `«${l.nombre}» debe ser un número entero.`;
        if (n < l.min || n > max) return `«${l.nombre}» debe estar entre ${l.min.toLocaleString('es-MX')} y ${max.toLocaleString('es-MX')}.`;
    }
    for (const [k, [min, max]] of Object.entries(LARGOS_PRODUCTO)) {
        const v = b[k];
        if (v === undefined || v === null) continue;
        const t = String(v).trim();
        if (k === 'nombre' && t.length < min) return 'El nombre debe tener al menos 2 caracteres.';
        if (t.length > max) return `El campo «${k.replace(/_/g, ' ')}» admite máximo ${max} caracteres.`;
    }
    return null;
}

app.post('/api/admin/productos', asyncRoute(async (req, res) => {
    const {
        nombre, descripcion, categoria_id, marca, precio, stock, stock_minimo,
        procesador, ram_gb, almacenamiento, tarjeta_grafica, pantalla,
        uso_recomendado, imagen_url, proveedor_id, vendedor_id, activo, restock, costo_unitario, destacado
    } = req.body;
    const materiales = Materiales.limpiar(req.body.materiales);

    if (!nombre || precio === undefined || precio < 0) {
        return res.status(400).json({ message: 'Nombre y precio válido son requeridos' });
    }
    const errProducto = validarProducto(req.body);
    if (errProducto) return res.status(400).json({ message: errProducto });

    const result = await pool.query(
        `INSERT INTO productos
         (nombre, descripcion, categoria_id, marca, precio, stock, stock_minimo,
          procesador, ram_gb, almacenamiento, tarjeta_grafica, pantalla,
          uso_recomendado, imagen_url, proveedor_id, vendedor_id, activo, restock, costo_unitario, destacado, materiales)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
         RETURNING *`,
        [nombre, descripcion || '', categoria_id || null, marca || '', precio, stock || 0, stock_minimo || 5,
            procesador || null, ram_gb || null, almacenamiento || null, tarjeta_grafica || null, pantalla || null,
            uso_recomendado || [], imagen_url || '', proveedor_id || null, vendedor_id || null,
            activo !== undefined ? activo : true, restock || 'push',
            costo_unitario === undefined || costo_unitario === '' ? null : costo_unitario, destacado === true, materiales]
    );
    const nuevo = result.rows[0];
    await guardarEmpaque(pool, nuevo.id, req.body);
    // El stock inicial también queda como movimiento (de dónde salió cada pieza)
    if (Number(nuevo.stock) > 0) {
        await pool.query(`INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, motivo, motivo_tipo, usuario_id, valor)
                          VALUES ($1,'entrada',$2,'Alta del producto con existencias iniciales','alta',$3,$4)`,
            [nuevo.id, nuevo.stock, req.usuario.id, redondear(Number(nuevo.costo_unitario || nuevo.precio) * Number(nuevo.stock))]);
    }
    await auditar(pool, req, { accion: 'producto_alta', entidad: 'producto', entidad_id: nuevo.id,
        despues: { nombre: nuevo.nombre, precio: nuevo.precio, costo_unitario: nuevo.costo_unitario, stock: nuevo.stock } });
    await generarOrdenAutomaticaSiCritico(pool, nuevo.id);
    res.status(201).json({ message: 'Producto creado', producto: nuevo });
}));

app.put('/api/admin/productos/:id', asyncRoute(async (req, res) => {
    const {
        nombre, descripcion, categoria_id, marca, precio, stock, stock_minimo,
        procesador, ram_gb, almacenamiento, tarjeta_grafica, pantalla,
        uso_recomendado, imagen_url, proveedor_id, activo, restock, costo_unitario, destacado
    } = req.body;

    const previo = (await pool.query('SELECT * FROM productos WHERE id = $1', [req.params.id])).rows[0];
    if (!previo) return res.status(404).json({ message: 'Producto no encontrado' });
    const errProducto = validarProducto({ ...req.body, stock: undefined });
    if (errProducto) return res.status(400).json({ message: errProducto });
    // El stock solo cambia con movimientos (entrada / salida), que dejan
    // rastro de quién, cuándo y por qué. Aquí no se acepta cambiarlo.
    if (stock !== undefined && stock !== null && stock !== '' && Number(stock) !== Number(previo.stock)) {
        return res.status(400).json({ message: 'Las existencias no se editan aquí: registra una entrada o salida de inventario (queda en la bitácora con su motivo).' });
    }

    const result = await pool.query(
        `UPDATE productos SET
            nombre = COALESCE($1, nombre), descripcion = COALESCE($2, descripcion),
            categoria_id = COALESCE($3, categoria_id), marca = COALESCE($4, marca),
            -- el stock no se toca aquí ($6 solo se valida arriba)
            precio = COALESCE($5, precio), stock = stock + 0 * COALESCE($6, 0),
            stock_minimo = COALESCE($7, stock_minimo), procesador = COALESCE($8, procesador),
            ram_gb = COALESCE($9, ram_gb), almacenamiento = COALESCE($10, almacenamiento),
            tarjeta_grafica = COALESCE($11, tarjeta_grafica), pantalla = COALESCE($12, pantalla),
            uso_recomendado = COALESCE($13, uso_recomendado), imagen_url = COALESCE($14, imagen_url),
            proveedor_id = COALESCE($15, proveedor_id), activo = COALESCE($16, activo),
            restock = COALESCE($17, restock), costo_unitario = COALESCE($18, costo_unitario),
            destacado = COALESCE($20, destacado), materiales = COALESCE($21::text[], materiales)
         WHERE id = $19 RETURNING *`,
        [nombre, descripcion, categoria_id, marca, precio, stock, stock_minimo, procesador, ram_gb,
            almacenamiento, tarjeta_grafica, pantalla, uso_recomendado, imagen_url, proveedor_id, activo, restock,
            costo_unitario === '' ? null : costo_unitario, req.params.id, typeof destacado === 'boolean' ? destacado : null,
            req.body.materiales === undefined ? null : Materiales.limpiar(req.body.materiales)]
    );
    if (result.rows.length === 0) return res.status(404).json({ message: 'Producto no encontrado' });
    await guardarEmpaque(pool, previo.id, req.body);
    const cambio = diferencias({ ...previo, materiales: Materiales.texto(previo.materiales) }, { ...result.rows[0], materiales: Materiales.texto(result.rows[0].materiales) },
        ['nombre', 'precio', 'costo_unitario', 'stock_minimo', 'activo', 'proveedor_id', 'restock', 'categoria_id', 'marca', 'materiales']);
    if (cambio) {
        const sube = Number(result.rows[0].precio) !== Number(previo.precio);
        await auditar(pool, req, { accion: sube ? 'producto_precio' : 'producto_edicion', entidad: 'producto', entidad_id: previo.id, ...cambio, motivo: req.body.motivo_cambio || null });
    }
    await generarOrdenAutomaticaSiCritico(pool, result.rows[0].id);
    res.json({ message: 'Producto actualizado', producto: result.rows[0] });
}));

// Estrategia logística de un producto: PUSH (reposición automática al
// llegar al mínimo) o PULL (reposición solo bajo pedido / demanda).
app.put('/api/admin/productos/:id/estrategia', asyncRoute(async (req, res) => {
    const estrategia = String(req.body.estrategia || req.body.restock || '').toLowerCase();
    if (!['push', 'pull'].includes(estrategia)) return res.status(400).json({ message: 'Estrategia no válida (PUSH o PULL)' });
    const r = await pool.query('UPDATE productos SET restock = $1 WHERE id = $2 RETURNING *', [estrategia, req.params.id]);
    if (r.rows.length === 0) return res.status(404).json({ message: 'Producto no encontrado' });
    // Si pasa a PUSH y ya está en su mínimo, se genera su pedido de reposición.
    await generarOrdenAutomaticaSiCritico(pool, r.rows[0].id);
    res.json({ message: `Estrategia actualizada a ${estrategia.toUpperCase()}`, producto: { ...r.rows[0], estrategia_logistica: estrategia.toUpperCase() } });
}));

// "Desactivar" un producto: sale del catálogo y ya no se puede comprar,
// pero toda su historia (ventas, movimientos, reseñas, garantías) sigue
// completa. Se vuelve a activar desde Editar o con el botón Activar.
app.delete('/api/admin/productos/:id', asyncRoute(async (req, res) => {
    const previo = (await pool.query('SELECT id, nombre, stock, precio, activo FROM productos WHERE id = $1', [req.params.id])).rows[0];
    if (!previo) return res.status(404).json({ message: 'Producto no encontrado' });
    if (!previo.activo) return res.json({ message: `"${previo.nombre}" ya estaba desactivado` });
    // Lo que queda en curso con este producto. Los pedidos ya hechos se
    // respetan (tienen sus piezas apartadas y se surten normal); en los
    // carritos aparece como "ya no está a la venta" y no se puede comprar.
    const enCurso = (await pool.query(
        `SELECT (SELECT COUNT(DISTINCT pe.id)::int FROM pedido_items pi JOIN pedidos pe ON pe.id = pi.pedido_id
                  WHERE pi.producto_id = $1 AND pe.estado IN ('pendiente','confirmado','procesando','enviado')) AS pedidos,
                (SELECT COUNT(*)::int FROM carrito_detalle WHERE producto_id = $1) AS carritos,
                (SELECT COUNT(*)::int FROM favoritos WHERE producto_id = $1) AS favoritos`, [req.params.id])).rows[0];
    await pool.query('UPDATE productos SET activo = false WHERE id = $1', [req.params.id]);
    await auditar(pool, req, { accion: 'producto_desactivado', entidad: 'producto', entidad_id: previo.id, antes: previo, despues: { activo: false, en_curso: enCurso } });
    const partes = [];
    if (enCurso.pedidos) partes.push(`${enCurso.pedidos} pedido(s) en proceso lo incluyen y se surtirán normalmente`);
    if (enCurso.carritos) partes.push(`está en ${enCurso.carritos} carrito(s), donde aparecerá como "ya no está a la venta"`);
    if (enCurso.favoritos) partes.push(`${enCurso.favoritos} cliente(s) lo tienen en favoritos y lo verán como no disponible`);
    res.json({ message: `"${previo.nombre}" se desactivó: ya no aparece en la tienda` + (partes.length ? '. ' + partes.join('; ') + '.' : '.'), en_curso: enCurso });
}));

// Borrado DEFINITIVO de la base de datos. Mientras no exista el rol de
// superadmin, solo un administrador que conozca el código del .env
// (CODIGO_BORRADO_DEFINITIVO) puede hacerlo. Sin ese código en el .env, el
// borrado definitivo está apagado. Además:
//   - el producto debe estar desactivado antes;
//   - si tiene historia (ventas, movimientos de inventario, órdenes de
//     compra, reseñas, garantías…) NO se borra: la base no lo permite y así
//     no quedan reportes, facturas o inventarios incompletos.
const CODIGO_BORRADO = String(process.env.CODIGO_BORRADO_DEFINITIVO || '').trim();
const borradoDefinitivoActivo = () => CODIGO_BORRADO.length >= 8;
function codigoBorradoValido(codigo) {
    if (!borradoDefinitivoActivo()) return false;
    const a = crypto.createHash('sha256').update(String(codigo || '')).digest();
    const b = crypto.createHash('sha256').update(CODIGO_BORRADO).digest();
    return crypto.timingSafeEqual(a, b);
}
app.get('/api/admin/productos/borrado-definitivo', (req, res) => {
    res.json({ activo: borradoDefinitivoActivo() && req.usuario.rol === 'admin' });
});
app.post('/api/admin/productos/:id/eliminar-definitivo', limiteAuth, asyncRoute(async (req, res) => {
    if (req.usuario.rol !== 'admin') return res.status(403).json({ message: 'Solo un administrador puede borrar productos definitivamente' });
    if (!borradoDefinitivoActivo()) return res.status(403).json({ message: 'El borrado definitivo está apagado (falta CODIGO_BORRADO_DEFINITIVO en el .env). Desactiva el producto en su lugar.' });
    const previo = (await pool.query('SELECT id, nombre, marca, precio, stock, activo FROM productos WHERE id = $1', [req.params.id])).rows[0];
    if (!previo) return res.status(404).json({ message: 'Producto no encontrado' });
    const motivo = String(req.body.motivo || '').trim().slice(0, 300);
    if (motivo.length < 5) return res.status(400).json({ message: 'Escribe el motivo del borrado (queda en la auditoría)' });
    if (!codigoBorradoValido(req.body.codigo)) {
        await seg.registrarEvento(req, { tipo: 'borrado_definitivo', severidad: 'alta', usuario_id: req.usuario.id,
            detalle: `${req.usuario.nombre} intentó borrar definitivamente "${previo.nombre}" con un código incorrecto` });
        return res.status(403).json({ message: 'El código de autorización no es correcto' });
    }
    if (previo.activo) return res.status(400).json({ message: 'Primero desactiva el producto; solo se borran productos desactivados' });
    if (Number(previo.stock) > 0) return res.status(400).json({ message: `Tiene ${previo.stock} pieza(s) en existencia. Registra su salida de inventario antes de borrarlo.` });
    // Algunas tablas borrarían o dejarían huérfana su historia en cascada
    // (reseñas, promociones, garantías, movimientos), así que se revisa antes.
    const historia = (await pool.query(
        `SELECT (SELECT COUNT(*) FROM pedido_items WHERE producto_id = $1)::int AS ventas,
                (SELECT COUNT(*) FROM movimientos_inventario WHERE producto_id = $1)::int AS movimientos,
                (SELECT COUNT(*) FROM ordenes_compra WHERE producto_id = $1)::int AS ordenes,
                (SELECT COUNT(*) FROM devolucion_items WHERE producto_id = $1)::int AS devoluciones,
                (SELECT COUNT(*) FROM resenas WHERE producto_id = $1 AND NOT oculta)::int AS resenas,
                (SELECT COUNT(*) FROM garantias WHERE producto_id = $1)::int AS garantias,
                ((SELECT COUNT(*) FROM promociones WHERE producto_id = $1) + (SELECT COUNT(*) FROM promocion_productos WHERE producto_id = $1))::int AS promociones`, [previo.id])).rows[0];
    const NOMBRES = { ventas: 'venta(s)', movimientos: 'movimiento(s) de inventario', ordenes: 'orden(es) de compra', devoluciones: 'devolución(es)', resenas: 'reseña(s)', garantias: 'garantía(s)', promociones: 'promoción(es)' };
    const tiene = Object.entries(historia).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${NOMBRES[k]}`);
    if (tiene.length) {
        return res.status(409).json({ message: `"${previo.nombre}" tiene historia en el sistema (${tiene.join(', ')}), así que no se puede borrar: déjalo desactivado.` });
    }

    const db = await pool.connect();
    try {
        await db.query('BEGIN');
        // Carritos y favoritos no son historia: se limpian con el producto.
        await db.query('DELETE FROM carrito_detalle WHERE producto_id = $1', [previo.id]);
        await db.query('DELETE FROM favoritos WHERE producto_id = $1', [previo.id]);
        await db.query('DELETE FROM productos WHERE id = $1', [previo.id]);
        await db.query('COMMIT');
    } catch (e) {
        await db.query('ROLLBACK').catch(() => {});
        // 23503: otra tabla lo usa (ventas, movimientos, reseñas…); P0001: tabla que no se reescribe.
        if (e.code === '23503' || e.code === 'P0001' || /llave foránea|foreign key|solo se puede agregar|no se puede/i.test(e.message)) {
            return res.status(409).json({ message: `"${previo.nombre}" tiene historia en el sistema (ventas, movimientos de inventario, órdenes de compra, reseñas o garantías), así que no se puede borrar: déjalo desactivado.` });
        }
        throw e;
    } finally { db.release(); }
    await auditar(pool, req, { accion: 'producto_eliminado', entidad: 'producto', entidad_id: previo.id, antes: previo, motivo });
    await seg.registrarEvento(req, { tipo: 'borrado_definitivo', severidad: 'media', usuario_id: req.usuario.id,
        detalle: `${req.usuario.nombre} borró definitivamente el producto "${previo.nombre}" (id ${previo.id}). Motivo: ${motivo}` });
    res.json({ message: `"${previo.nombre}" se borró definitivamente` });
}));

// Restock manual desde el admin
app.post('/api/admin/productos/:id/restock', asyncRoute(async (req, res) => {
    const cantidad = Number(req.body.cantidad);
    if (!Number.isInteger(cantidad) || cantidad < 1) return res.status(400).json({ message: 'Cantidad inválida' });
    if (cantidad > INV_MAX_MOVIMIENTO) return res.status(400).json({ message: `Máximo ${INV_MAX_MOVIMIENTO} piezas por movimiento` });
    const motivo = String(req.body.motivo || 'Restock manual desde admin').slice(0, 300);
    const db = await pool.connect();
    let nuevoStock;
    try {
        await db.query('BEGIN');
        const prod = (await db.query('SELECT * FROM productos WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
        if (!prod) { await db.query('ROLLBACK'); return res.status(404).json({ message: 'Producto no encontrado' }); }
        const excede = excedeExistencia(prod.stock, cantidad);
        if (excede) { await db.query('ROLLBACK'); return res.status(400).json({ message: excede }); }
        nuevoStock = prod.stock + cantidad;
        await db.query('UPDATE productos SET stock = $1 WHERE id = $2', [nuevoStock, req.params.id]);
        await db.query(
            `INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, motivo, motivo_tipo, usuario_id, valor) VALUES ($1,'entrada',$2,$3,'compra',$4,$5)`,
            [req.params.id, cantidad, motivo, req.usuario.id, redondear(Number(prod.costo_unitario || prod.precio) * cantidad)]);
        await auditar(db, req, { accion: 'entrada_inventario', entidad: 'producto', entidad_id: prod.id, antes: { stock: prod.stock }, despues: { stock: nuevoStock }, motivo });
        await db.query('COMMIT');
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; } finally { db.release(); }
    await generarOrdenAutomaticaSiCritico(pool, req.params.id);
    res.json({ message: 'Restock aplicado', stock_nuevo: nuevoStock });
}));

app.get('/api/admin/movimientos-inventario', asyncRoute(async (req, res) => {
    const { tipo, producto_id } = req.query;
    const cond = [];
    const values = [];
    let i = 1;
    if (tipo) { cond.push(`m.tipo = $${i++}`); values.push(tipo); }
    if (producto_id) { cond.push(`m.producto_id = $${i++}`); values.push(producto_id); }
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    // El panel solo recibe la fecha del movimiento. La hora real del registro,
    // quién corrigió la fecha y el historial de correcciones se quedan en la
    // base (columnas fecha, fecha_cambiada_* y movimientos_inventario_fechas)
    // para revisar incoherencias; no se mandan al navegador.
    const result = await pool.query(`
        SELECT ${COLS_MOVINV_PANEL}, p.nombre AS producto_nombre, u.nombre AS usuario_nombre
        FROM movimientos_inventario m
        LEFT JOIN productos p ON m.producto_id = p.id
        LEFT JOIN usuarios u ON m.usuario_id = u.id
        ${where}
        ORDER BY COALESCE(m.fecha_movimiento, m.fecha) DESC, m.id DESC LIMIT 200
    `, values);
    res.json(result.rows);
}));

const COLS_MOVINV_PANEL = `m.id, m.producto_id, m.tipo, m.cantidad, m.motivo, m.motivo_tipo, m.usuario_id, m.estado, m.valor,
       m.aprobado_por, m.nota_resolucion, COALESCE(m.fecha_movimiento, m.fecha) AS fecha, COALESCE(m.fecha_movimiento, m.fecha) AS fecha_movimiento`;
const movPanel = (m) => { const { fecha, fecha_movimiento, fecha_cambiada_por, fecha_cambiada_en, resuelto_fecha, ...resto } = m; return { ...resto, fecha: fecha_movimiento || fecha, fecha_movimiento: fecha_movimiento || fecha }; };

// Fecha que escribe el empleado (input datetime-local o YYYY-MM-DD).
// null = no mandó fecha; Error = fecha no válida o futura.
function fechaDeclarada(v) {
    if (v == null || v === '') return null;
    const txt = String(v).trim();
    if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$/.test(txt)) return new Error('Fecha no válida');
    const d = new Date(txt.length === 10 ? txt + 'T12:00' : txt.replace(' ', 'T'));
    if (Number.isNaN(d.getTime())) return new Error('Fecha no válida');
    if (d.getTime() > Date.now() + 5 * 60000) return new Error('La fecha del movimiento no puede ser futura');
    if (d.getTime() < Date.now() - 366 * 86400000) return new Error('La fecha del movimiento no puede tener más de un año');
    return d;
}

// Corregir la fecha de un movimiento: la fecha de registro no cambia y la
// corrección queda en el historial (anterior, nueva, quién, por qué, cuándo).
// Un empleado corrige solo los suyos; los del sistema y los de otros, un admin.
app.put('/api/admin/movimientos-inventario/:id/fecha', asyncRoute(async (req, res) => {
    const nueva = fechaDeclarada(req.body.fecha);
    const motivo = String(req.body.motivo || '').trim().slice(0, 300);
    if (!nueva) return res.status(400).json({ message: 'Indica la nueva fecha del movimiento' });
    if (nueva instanceof Error) return res.status(400).json({ message: nueva.message });
    if (motivo.length < 10) return res.status(400).json({ message: 'Explica por qué cambia la fecha (al menos 10 caracteres)' });
    const db = await pool.connect();
    try {
        await db.query('BEGIN');
        const m = (await db.query('SELECT * FROM movimientos_inventario WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
        if (!m) { await db.query('ROLLBACK'); return res.status(404).json({ message: 'Movimiento no encontrado' }); }
        if (req.usuario.rol !== 'admin' && Number(m.usuario_id) !== Number(req.usuario.id)) {
            await db.query('ROLLBACK');
            return res.status(403).json({ message: 'Solo puedes corregir la fecha de movimientos que registraste tú; pídeselo a un administrador' });
        }
        const anterior = m.fecha_movimiento || m.fecha;
        await db.query("SELECT set_config('kozmok.motivo_fecha', $1, true)", [motivo]);
        const r = (await db.query(
            'UPDATE movimientos_inventario SET fecha_movimiento = $1, fecha_cambiada_por = $2 WHERE id = $3 RETURNING *',
            [nueva, req.usuario.id, m.id])).rows[0];
        await auditar(db, req, {
            accion: 'fecha_movimiento_corregida', entidad: 'movimiento_inventario', entidad_id: m.id,
            antes: { fecha_movimiento: anterior }, despues: { fecha_movimiento: r.fecha_movimiento }, motivo,
        });
        await db.query('COMMIT');
        res.json({ ...movPanel(r), message: 'Fecha del movimiento actualizada' });
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; } finally { db.release(); }
}));

// El historial de correcciones (movimientos_inventario_fechas) no tiene
// ruta en la API a propósito: solo se consulta en la base de datos.

// Registrar un movimiento manual (ajuste, merma, conteo físico, etc.) —
// a diferencia del restock rápido, aquí también se puede registrar una
// SALIDA manual, con su propio motivo.
// Motivos de un movimiento manual. Las salidas (bajas) siempre llevan un
// detalle escrito; las de un empleado que no es administrador y pasan del
// umbral quedan PENDIENTES (no tocan el stock) hasta que un administrador
// las apruebe: así nadie puede dar de baja mercancía valiosa solo.
const MOTIVOS_INV = {
    entrada: { compra: 'Compra a proveedor', devolucion_cliente: 'Devolución de cliente', donacion_recibida: 'Donación o regalo recibido', conteo: 'Ajuste por conteo físico', otro: 'Otro' },
    salida: { merma: 'Merma / daño', falla: 'Falla o defecto de fábrica', siniestro: 'Siniestro (inundación, incendio, sismo…)', robo: 'Robo o extravío',
        sorteo: 'Sorteo, rifa o premio', donacion: 'Donación', conteo: 'Ajuste por conteo físico', uso_interno: 'Muestra o uso interno',
        devolucion_proveedor: 'Devolución a proveedor', reemplazo_cliente: 'Reemplazo a cliente (cambio)', otro: 'Otro' },
};
// Salidas que, sin importar cuántas piezas sean, aprueba un administrador:
// mercancía que se pierde o se regala (control interno contra fraudes).
const MOTIVOS_CON_FIRMA = ['robo', 'siniestro', 'sorteo', 'donacion'];
// Qué conviene escribir en el detalle de cada motivo (el panel lo muestra
// como ejemplo en el campo).
const AYUDA_MOTIVO = {
    falla: 'Qué falla tiene, número de serie y si se reclamará al proveedor',
    siniestro: 'Qué pasó (inundación, incendio…), fecha, área del almacén afectada y folio de la aseguradora si lo hay',
    robo: 'Cómo se detectó, quién lo reportó y folio de la denuncia si la hay',
    sorteo: 'Nombre del sorteo o dinámica, fecha y ganador (nombre o folio)',
    donacion: 'A quién se donó (institución), quién la autorizó y folio del recibo de donativo',
    donacion_recibida: 'De quién se recibió y para qué',
    merma: 'Cómo se dañó y quién lo detectó',
};
const BAJA_UMBRAL_VALOR = Number(process.env.BAJA_UMBRAL_VALOR) || 3000;   // pesos
const BAJA_UMBRAL_PIEZAS = Number(process.env.BAJA_UMBRAL_PIEZAS) || 3;
// Piezas máximas en un solo movimiento, restock u orden de compra (contra
// errores de dedo: 1000 en vez de 10). Configurable en el .env.
const INV_MAX_MOVIMIENTO = Math.max(1, Math.min(100000, Number(process.env.INVENTARIO_MAX_POR_MOVIMIENTO) || 100));
// Existencias máximas de un producto (lo que cabe en el almacén): una entrada
// que lo rebase se rechaza. Configurable en el .env.
const INV_MAX_EXISTENCIA = Math.max(1, Math.min(1000000, Number(process.env.INVENTARIO_MAX_EXISTENCIA) || 200));
const excedeExistencia = (stock, cantidad) => Number(stock) + Number(cantidad) > INV_MAX_EXISTENCIA
    ? `Con esta entrada quedarían ${(Number(stock) + Number(cantidad)).toLocaleString('es-MX')} piezas; el máximo por producto es ${INV_MAX_EXISTENCIA.toLocaleString('es-MX')} (hoy hay ${Number(stock).toLocaleString('es-MX')}).`
    : null;
app.get('/api/admin/movimientos-inventario/motivos', (req, res) => res.json({ motivos: MOTIVOS_INV, con_firma: MOTIVOS_CON_FIRMA, ayuda: AYUDA_MOTIVO, umbral_valor: BAJA_UMBRAL_VALOR, umbral_piezas: BAJA_UMBRAL_PIEZAS, max_movimiento: INV_MAX_MOVIMIENTO, max_existencia: INV_MAX_EXISTENCIA }));

app.post('/api/admin/movimientos-inventario', asyncRoute(async (req, res) => {
    // La fecha de REGISTRO la pone la base de datos; la del movimiento (cuándo
    // pasó) la puede indicar el empleado y se guarda aparte.
    const { producto_id, tipo } = req.body;
    const fechaMov = fechaDeclarada(req.body.fecha);
    if (fechaMov instanceof Error) return res.status(400).json({ message: fechaMov.message });
    const cantidad = Number(req.body.cantidad);
    const motivoTipo = String(req.body.motivo_tipo || '');
    const detalle = String(req.body.detalle || req.body.motivo || '').trim().slice(0, 300);
    if (!producto_id || !['entrada', 'salida'].includes(tipo) || !Number.isInteger(cantidad) || cantidad < 1) {
        return res.status(400).json({ message: 'Producto, tipo y una cantidad entera mayor a 0 son obligatorios' });
    }
    if (cantidad > INV_MAX_MOVIMIENTO) {
        return res.status(400).json({ message: `Máximo ${INV_MAX_MOVIMIENTO} piezas por movimiento. Si de verdad son más, regístralo en varios movimientos.` });
    }
    if (!MOTIVOS_INV[tipo][motivoTipo]) return res.status(400).json({ message: 'Elige el motivo del movimiento' });
    if ((tipo === 'salida' || ['otro', 'conteo'].includes(motivoTipo)) && detalle.length < 10) {
        return res.status(400).json({ message: 'Describe qué pasó (al menos 10 caracteres): queda en la bitácora junto con tu nombre' });
    }
    const db = await pool.connect();
    try {
        await db.query('BEGIN');
        const prod = (await db.query('SELECT id, nombre, stock, precio, costo_unitario FROM productos WHERE id = $1 FOR UPDATE', [producto_id])).rows[0];
        if (!prod) { await db.query('ROLLBACK'); return res.status(404).json({ message: 'Producto no encontrado' }); }
        if (tipo === 'salida' && prod.stock < cantidad) {
            await db.query('ROLLBACK');
            return res.status(400).json({ message: `Solo hay ${prod.stock} en stock; no se puede registrar una salida mayor` });
        }
        if (tipo === 'entrada' && excedeExistencia(prod.stock, cantidad)) {
            await db.query('ROLLBACK');
            return res.status(400).json({ message: excedeExistencia(prod.stock, cantidad) });
        }
        const valor = redondear(Number(prod.costo_unitario || prod.precio) * cantidad);
        const necesitaFirma = tipo === 'salida' && req.usuario.rol !== 'admin'
            && (valor >= BAJA_UMBRAL_VALOR || cantidad >= BAJA_UMBRAL_PIEZAS || MOTIVOS_CON_FIRMA.includes(motivoTipo));
        const motivo = `${MOTIVOS_INV[tipo][motivoTipo]}${detalle ? ': ' + detalle : ''}`;
        const mov = (await db.query(
            `INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, motivo, motivo_tipo, usuario_id, estado, valor, fecha_movimiento)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
            [producto_id, tipo, cantidad, motivo, motivoTipo, req.usuario.id, necesitaFirma ? 'pendiente' : 'aplicado', valor, fechaMov])).rows[0];
        if (!necesitaFirma) {
            await db.query('UPDATE productos SET stock = stock + $1 WHERE id = $2', [(tipo === 'entrada' ? 1 : -1) * cantidad, producto_id]);
        }
        await auditar(db, req, {
            accion: necesitaFirma ? 'baja_solicitada' : (tipo === 'entrada' ? 'entrada_inventario' : 'baja_inventario'),
            entidad: 'producto', entidad_id: producto_id,
            antes: { stock: prod.stock }, despues: { stock: necesitaFirma ? prod.stock : prod.stock + (tipo === 'entrada' ? cantidad : -cantidad), movimiento: mov.id, valor,
                fecha_movimiento: mov.fecha_movimiento },
            motivo,
        });
        await db.query('COMMIT');
        if (!necesitaFirma && tipo === 'salida') await generarOrdenAutomaticaSiCritico(pool, producto_id, 'demanda');
        res.status(201).json({
            ...movPanel(mov),
            message: necesitaFirma
                ? `La baja de ${cantidad} × ${prod.nombre} (${precioTxt(valor)}) quedó pendiente: un administrador debe aprobarla antes de que salga del inventario.`
                : `Movimiento registrado (${tipo === 'entrada' ? '+' : '−'}${cantidad})`,
        });
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; } finally { db.release(); }
}));

// Bajas pendientes de aprobación (las ve quien puede aprobar: administrador)
app.get('/api/admin/movimientos-inventario/pendientes', asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT m.id, COALESCE(m.fecha_movimiento, m.fecha) AS fecha, m.tipo, m.cantidad, m.motivo, m.motivo_tipo, m.valor, p.nombre AS producto_nombre, p.stock,
                u.nombre AS usuario_nombre
         FROM movimientos_inventario m JOIN productos p ON p.id = m.producto_id LEFT JOIN usuarios u ON u.id = m.usuario_id
         WHERE m.estado = 'pendiente' ORDER BY m.id`);
    res.json(r.rows);
}));
app.post('/api/admin/movimientos-inventario/:id/resolver', requireAdmin, asyncRoute(async (req, res) => {
    const aprobar = req.body.decision === 'aprobar';
    const nota = String(req.body.nota || '').trim().slice(0, 300);
    if (!aprobar && nota.length < 5) return res.status(400).json({ message: 'Escribe por qué se rechaza' });
    const db = await pool.connect();
    try {
        await db.query('BEGIN');
        const m = (await db.query(`SELECT * FROM movimientos_inventario WHERE id = $1 FOR UPDATE`, [req.params.id])).rows[0];
        if (!m || m.estado !== 'pendiente') { await db.query('ROLLBACK'); return res.status(400).json({ message: 'Esa solicitud ya no está pendiente' }); }
        // Segunda firma: quien solicita la baja no la puede aprobar.
        if (Number(m.usuario_id) === Number(req.usuario.id)) { await db.query('ROLLBACK'); return res.status(403).json({ message: 'Otra persona debe aprobar tu propia solicitud' }); }
        const prod = (await db.query('SELECT stock, nombre FROM productos WHERE id = $1 FOR UPDATE', [m.producto_id])).rows[0];
        if (aprobar && prod.stock < m.cantidad) { await db.query('ROLLBACK'); return res.status(400).json({ message: `Ya solo hay ${prod.stock} en stock; no se puede aplicar la baja` }); }
        await db.query(`UPDATE movimientos_inventario SET estado = $2, aprobado_por = $3, nota_resolucion = $4 WHERE id = $1`,
            [m.id, aprobar ? 'aplicado' : 'rechazado', req.usuario.id, nota || null]);
        if (aprobar) await db.query('UPDATE productos SET stock = stock - $1 WHERE id = $2', [m.cantidad, m.producto_id]);
        await auditar(db, req, { accion: aprobar ? 'baja_aprobada' : 'baja_rechazada', entidad: 'producto', entidad_id: m.producto_id,
            antes: { stock: prod.stock, movimiento: m.id, solicitada_por: m.usuario_id }, despues: { stock: aprobar ? prod.stock - m.cantidad : prod.stock }, motivo: nota || m.motivo });
        await db.query('COMMIT');
        if (aprobar) await generarOrdenAutomaticaSiCritico(pool, m.producto_id, 'demanda');
        res.json({ message: aprobar ? `Baja aprobada: salieron ${m.cantidad} × ${prod.nombre}` : 'Baja rechazada; el stock no cambió' });
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; } finally { db.release(); }
}));



// =========================================================
// REABASTO AUTOMÁTICO (SCM)
// Para no depender de que alguien haga el restock a mano:
//   1) Cuando un producto llega a su stock mínimo, el sistema genera
//      solo el pedido de reposición a su proveedor y lo deja "en
//      proceso" (enviado al proveedor).
//        - PUSH: se pide en cuanto toca el mínimo, venga de donde venga.
//        - PULL: solo se pide cuando lo dispara la demanda (una venta o
//          una salida de inventario).
//   2) Cuando llega la fecha estimada de entrega (hoy + días de entrega
//      del proveedor), el pedido se surte solo: sube el stock y queda el
//      movimiento de entrada registrado a nombre del sistema.
// Se configura en config_scm (pantalla Pedidos del SCM):
//   reabasto_automatico = 'si' | 'no'
//   entrega             = 'fecha' (según el proveedor) | 'inmediata'
// =========================================================
const CONFIG_SCM_DEFAULT = { reabasto_automatico: 'si', entrega: 'fecha' };

async function leerConfigScm(db) {
    const cfg = { ...CONFIG_SCM_DEFAULT };
    const r = await db.query('SELECT clave, valor FROM config_scm');
    r.rows.forEach((f) => { cfg[f.clave] = f.valor; });
    return cfg;
}

// Crea un pedido de reposición (orden de compra) con su folio OC-xxxx.
// Si no se da fecha estimada, se calcula con el tiempo de entrega del proveedor.
async function crearOrdenCompra(db, { producto_id, proveedor_id, cantidad, notas, usuario_id, estado = 'pendiente', fecha_estimada = null }) {
    const ins = await db.query(
        `INSERT INTO ordenes_compra (folio, proveedor_id, producto_id, cantidad, notas, usuario_id, estado, fecha_estimada)
         VALUES ('OC-TMP', $1, $2, $3, $4, $5, $6,
                 COALESCE($7::date, CURRENT_DATE + (SELECT tiempo_entrega_dias FROM proveedores WHERE id = $1)))
         RETURNING id`,
        [proveedor_id, producto_id, cantidad, notas || null, usuario_id || null, estado, fecha_estimada || null]
    );
    const fin = await db.query(`UPDATE ordenes_compra SET folio = 'OC-' || (1000 + id) WHERE id = $1 RETURNING *`, [ins.rows[0].id]);
    return fin.rows[0];
}

// Surte (recibe) un pedido de reposición: sube el stock y registra el
// movimiento de entrada. usuarioId null = lo hizo el sistema solo.
async function surtirOrdenCompra(db, orden, usuarioId) {
    await db.query('UPDATE productos SET stock = stock + $1 WHERE id = $2', [orden.cantidad, orden.producto_id]);
    const pr = await db.query('SELECT nombre FROM proveedores WHERE id = $1', [orden.proveedor_id]);
    const proveedor = pr.rows[0] ? pr.rows[0].nombre : null;
    const motivo = usuarioId
        ? `Recepción de pedido ${orden.folio}${proveedor ? ` (${proveedor})` : ''}`
        : `Reabasto automático: pedido ${orden.folio} surtido${proveedor ? ` por ${proveedor}` : ''}`;
    await db.query(
        `INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, motivo, usuario_id) VALUES ($1,'entrada',$2,$3,$4)`,
        [orden.producto_id, orden.cantidad, motivo, usuarioId || null]
    );
    const r = await db.query(
        `UPDATE ordenes_compra SET estado = 'recibido', fecha_recibido = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *`,
        [orden.id]
    );
    return r.rows[0];
}

// Si un producto está en (o cae en) stock crítico, tiene proveedor y no
// tiene ya un pedido abierto, genera uno solo (ver reglas push/pull
// arriba). origen = 'demanda' cuando lo dispara una venta o salida.
// Devuelve el pedido generado, o null si no hizo falta.
async function generarOrdenAutomaticaSiCritico(db, productoId, origen = 'sistema') {
    const cfg = await leerConfigScm(db);
    if (cfg.reabasto_automatico !== 'si') return null;

    const prod = await db.query('SELECT stock, stock_minimo, proveedor_id, restock, activo FROM productos WHERE id = $1', [productoId]);
    if (prod.rows.length === 0) return null;
    const p = prod.rows[0];
    if (!p.activo || !p.proveedor_id || p.stock > p.stock_minimo) return null;
    if (p.restock === 'pull' && origen !== 'demanda') return null;

    const abierta = await db.query(
        `SELECT id FROM ordenes_compra WHERE producto_id = $1 AND estado IN ('pendiente','en_proceso') LIMIT 1`,
        [productoId]
    );
    if (abierta.rows.length > 0) return null;

    const cantidad = Math.max((p.stock_minimo * 2) - p.stock, p.stock_minimo, 1);
    const notas = p.restock === 'pull'
        ? 'Generada automáticamente (pull): la demanda dejó el producto en stock crítico'
        : 'Generada automáticamente (push): el producto llegó a su stock mínimo';
    let orden = await crearOrdenCompra(db, {
        producto_id: productoId, proveedor_id: p.proveedor_id, cantidad, notas, usuario_id: null, estado: 'en_proceso',
    });
    if (cfg.entrega === 'inmediata') orden = await surtirOrdenCompra(db, orden, null);
    return orden;
}

// Barrido periódico: surte los pedidos en proceso cuya fecha ya llegó y
// genera los pedidos push que falten. Corre al arrancar, cada minuto y
// cuando se abre la pantalla de Pedidos.
let reabastoCorriendo = false;
async function procesarReabastoAutomatico() {
    const resultado = { surtidos: [], generados: [] };
    if (reabastoCorriendo) return resultado;
    reabastoCorriendo = true;
    const client = await pool.connect();
    try {
        const cfg = await leerConfigScm(client);
        if (cfg.reabasto_automatico !== 'si') return resultado;
        await client.query('BEGIN');
        const listos = await client.query(
            `SELECT * FROM ordenes_compra
             WHERE estado = 'en_proceso' ${cfg.entrega === 'inmediata' ? '' : 'AND fecha_estimada <= CURRENT_DATE'}
             ORDER BY id FOR UPDATE`
        );
        for (const o of listos.rows) resultado.surtidos.push((await surtirOrdenCompra(client, o, null)).folio);

        const criticos = await client.query(
            `SELECT id FROM productos
             WHERE activo = true AND restock = 'push' AND proveedor_id IS NOT NULL AND stock <= stock_minimo`
        );
        for (const p of criticos.rows) {
            const o = await generarOrdenAutomaticaSiCritico(client, p.id);
            if (o) resultado.generados.push(o.folio);
        }
        await client.query('COMMIT');
        if (resultado.surtidos.length || resultado.generados.length) {
            console.log(`Reabasto automático: ${resultado.generados.length} pedido(s) generado(s), ${resultado.surtidos.length} surtido(s)`);
        }
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Reabasto automático ->', e.message);
    } finally {
        client.release();
        reabastoCorriendo = false;
    }
    return resultado;
}

app.get('/api/admin/scm/config', asyncRoute(async (req, res) => {
    res.json(await leerConfigScm(pool));
}));

app.put('/api/admin/scm/config', asyncRoute(async (req, res) => {
    const { reabasto_automatico, entrega } = req.body;
    if (reabasto_automatico !== undefined && !['si', 'no'].includes(reabasto_automatico)) {
        return res.status(400).json({ message: 'Valor no válido para reabasto automático' });
    }
    if (entrega !== undefined && !['fecha', 'inmediata'].includes(entrega)) {
        return res.status(400).json({ message: 'Valor no válido para la entrega' });
    }
    for (const [clave, valor] of Object.entries({ reabasto_automatico, entrega })) {
        if (valor === undefined) continue;
        await pool.query(
            `INSERT INTO config_scm (clave, valor) VALUES ($1,$2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`,
            [clave, valor]
        );
    }
    const resultado = await procesarReabastoAutomatico();
    res.json({ config: await leerConfigScm(pool), ...resultado });
}));

// "Ejecutar ahora": corre el barrido sin esperar al siguiente minuto.
app.post('/api/admin/scm/reabasto', asyncRoute(async (req, res) => {
    res.json(await procesarReabastoAutomatico());
}));

// =========================================================
// ADMIN: PEDIDOS SCM
// Vista única de los pedidos que mueven el inventario:
//   - Reposición: pedidos a proveedores (tabla ordenes_compra), entran.
//   - Venta: partidas de pedidos de clientes (tienda y ERP), salen.
// Estados unificados: pendiente, en_proceso, surtido, cancelado.
// =========================================================
app.get('/api/admin/pedidos-scm', asyncRoute(async (req, res) => {
    await procesarReabastoAutomatico();
    const tipo = ['reposicion', 'venta'].includes(req.query.tipo) ? req.query.tipo : '';
    const estado = ['pendiente', 'en_proceso', 'surtido', 'cancelado'].includes(req.query.estado) ? req.query.estado : '';
    const result = await pool.query(`
        SELECT * FROM (
            SELECT 'reposicion' AS tipo, oc.id, oc.folio, oc.fecha_creacion AS fecha, oc.fecha_estimada,
                   oc.fecha_recibido AS fecha_surtido, oc.producto_id, p.nombre AS producto_nombre, oc.cantidad,
                   CASE oc.estado WHEN 'recibido' THEN 'surtido' ELSE oc.estado END AS estado,
                   oc.proveedor_id, pr.nombre AS contraparte, oc.notas, NULL AS origen,
                   COALESCE(oc.notas LIKE 'Generada automáticamente%', false) AS automatico,
                   p.restock, ROUND(COALESCE(p.costo_unitario, 0) * oc.cantidad, 2) AS total,
                   u.nombre AS usuario_nombre
            FROM ordenes_compra oc
            LEFT JOIN productos p ON oc.producto_id = p.id
            LEFT JOIN proveedores pr ON oc.proveedor_id = pr.id
            LEFT JOIN usuarios u ON oc.usuario_id = u.id
            UNION ALL
            SELECT 'venta', pe.id, pe.numero_orden, pe.fecha_pedido, NULL,
                   pe.fecha_entrega, pi.producto_id, p.nombre, pi.cantidad,
                   CASE WHEN pe.estado = 'pendiente' THEN 'pendiente'
                        WHEN pe.estado = 'entregado' THEN 'surtido'
                        WHEN pe.estado = 'cancelado' THEN 'cancelado'
                        ELSE 'en_proceso' END,
                   NULL, c.nombre, NULL, pe.origen, false,
                   p.restock, pi.subtotal, NULL
            FROM pedido_items pi
            JOIN pedidos pe ON pi.pedido_id = pe.id
            LEFT JOIN productos p ON pi.producto_id = p.id
            LEFT JOIN clientes c ON pe.cliente_id = c.id
        ) x
        WHERE ($1 = '' OR x.tipo = $1) AND ($2 = '' OR x.estado = $2)
        ORDER BY x.fecha DESC
        LIMIT 300
    `, [tipo, estado]);
    res.json(result.rows);
}));

// =========================================================
// ADMIN: PEDIDOS DE REPOSICIÓN (órdenes de compra a proveedores)
// El lado "de entrada" de la cadena de suministro: al surtirse un
// pedido (a mano o por el reabasto automático) el stock sube y queda
// registrado el movimiento de inventario.
// =========================================================
app.get('/api/admin/ordenes-compra', asyncRoute(async (req, res) => {
    const { estado } = req.query;
    const cond = estado && estado !== 'Todas' ? 'WHERE oc.estado = $1' : '';
    const values = cond ? [estado] : [];
    const result = await pool.query(`
        SELECT oc.*, p.nombre AS producto_nombre, p.stock AS producto_stock, p.stock_minimo,
               pr.nombre AS proveedor_nombre, pr.tiempo_entrega_dias, u.nombre AS usuario_nombre
        FROM ordenes_compra oc
        LEFT JOIN productos p ON oc.producto_id = p.id
        LEFT JOIN proveedores pr ON oc.proveedor_id = pr.id
        LEFT JOIN usuarios u ON oc.usuario_id = u.id
        ${cond}
        ORDER BY oc.fecha_creacion DESC
    `, values);
    res.json(result.rows);
}));

app.post('/api/admin/ordenes-compra', asyncRoute(async (req, res) => {
    const { producto_id, proveedor_id, cantidad, notas, fecha_estimada } = req.body;
    if (!producto_id || !Number.isInteger(Number(cantidad)) || Number(cantidad) < 1) {
        return res.status(400).json({ message: 'Producto y una cantidad entera mayor a 0 son obligatorios' });
    }
    if (Number(cantidad) > INV_MAX_MOVIMIENTO) {
        return res.status(400).json({ message: `Máximo ${INV_MAX_MOVIMIENTO} piezas por orden de compra` });
    }
    const prod = await pool.query('SELECT proveedor_id, stock FROM productos WHERE id = $1', [producto_id]);
    if (prod.rows.length === 0) return res.status(404).json({ message: 'Producto no encontrado' });
    const excedeOc = excedeExistencia(prod.rows[0].stock, cantidad);
    if (excedeOc) return res.status(400).json({ message: excedeOc });
    const proveedorFinal = proveedor_id || prod.rows[0].proveedor_id;
    if (!proveedorFinal) return res.status(400).json({ message: 'Este producto no tiene proveedor asignado; elige uno' });

    const orden = await crearOrdenCompra(pool, {
        producto_id, proveedor_id: proveedorFinal, cantidad, notas, usuario_id: req.usuario.id, fecha_estimada,
    });
    res.status(201).json(orden);
}));

// Editar un pedido de reposición que todavía no se surte ni se cancela.
app.put('/api/admin/ordenes-compra/:id', asyncRoute(async (req, res) => {
    const { cantidad, proveedor_id, fecha_estimada, notas } = req.body;
    if (cantidad !== undefined && (!Number.isInteger(Number(cantidad)) || Number(cantidad) < 1)) {
        return res.status(400).json({ message: 'La cantidad debe ser mayor a 0' });
    }
    if (cantidad !== undefined && Number(cantidad) > INV_MAX_MOVIMIENTO) {
        return res.status(400).json({ message: `Máximo ${INV_MAX_MOVIMIENTO} piezas por orden de compra` });
    }
    const oc = await pool.query('SELECT estado FROM ordenes_compra WHERE id = $1', [req.params.id]);
    if (oc.rows.length === 0) return res.status(404).json({ message: 'Pedido no encontrado' });
    if (!['pendiente', 'en_proceso'].includes(oc.rows[0].estado)) {
        return res.status(400).json({ message: 'Solo se pueden editar pedidos pendientes o en proceso' });
    }
    const result = await pool.query(
        `UPDATE ordenes_compra SET
            cantidad = COALESCE($1, cantidad), proveedor_id = COALESCE($2, proveedor_id),
            fecha_estimada = COALESCE($3::date, fecha_estimada), notas = COALESCE($4, notas)
         WHERE id = $5 RETURNING *`,
        [cantidad || null, proveedor_id || null, fecha_estimada || null, notas ?? null, req.params.id]
    );
    res.json(result.rows[0]);
}));

app.put('/api/admin/ordenes-compra/:id/estado', asyncRoute(async (req, res) => {
    // 'surtido' es el nombre que usa el documento; internamente es 'recibido'.
    const estado = req.body.estado === 'surtido' ? 'recibido' : req.body.estado;
    if (!['pendiente', 'en_proceso', 'recibido', 'cancelado'].includes(estado)) {
        return res.status(400).json({ message: 'Estado no válido' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const oc = await client.query('SELECT * FROM ordenes_compra WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (oc.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Pedido no encontrado' }); }
        const orden = oc.rows[0];
        if (orden.estado === 'recibido' || orden.estado === 'cancelado') {
            await client.query('ROLLBACK');
            return res.status(400).json({ message: `Este pedido ya está ${orden.estado === 'recibido' ? 'surtido' : 'cancelado'} y no se puede modificar` });
        }

        let final;
        if (estado === 'recibido') {
            final = await surtirOrdenCompra(client, orden, req.usuario.id);
            // Si lo recibido no alcanzó para salir de stock crítico, se pide otra vez.
            await generarOrdenAutomaticaSiCritico(client, orden.producto_id);
        } else {
            const r = await client.query('UPDATE ordenes_compra SET estado = $1 WHERE id = $2 RETURNING *', [estado, req.params.id]);
            final = r.rows[0];
        }
        await client.query('COMMIT');
        res.json(final);
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}));

// =========================================================
// ADMIN: PANEL SCM — nivel de madurez y métricas de logística
// Todo calculado a partir de datos reales (nada fijo a mano):
// entre más de estos puntos estén realmente en uso, más avanzado
// el nivel — así el nivel sube solo conforme se usa el sistema.
// =========================================================
app.get('/api/admin/scm/resumen', asyncRoute(async (req, res) => {
    const stats = await pool.query(`
        SELECT
            (SELECT COUNT(*) FROM productos WHERE activo = true) AS total_productos,
            (SELECT COUNT(*) FROM proveedores WHERE activo = true) AS total_proveedores,
            (SELECT COUNT(*) FROM ordenes_compra WHERE estado IN ('pendiente','en_proceso')) AS ordenes_pendientes,
            (SELECT COUNT(*) FROM productos WHERE activo = true AND stock <= stock_minimo) AS stock_bajo
    `);

    const masVendidos = await pool.query(`
        SELECT p.id, p.nombre, COALESCE(SUM(pi.cantidad) FILTER (WHERE pe.estado <> 'cancelado'), 0) AS unidades_vendidas
        FROM productos p
        LEFT JOIN pedido_items pi ON pi.producto_id = p.id
        LEFT JOIN pedidos pe ON pi.pedido_id = pe.id
        WHERE p.activo = true
        GROUP BY p.id ORDER BY unidades_vendidas DESC LIMIT 6
    `);

    // (el stock se suma aparte: con el JOIN a las partidas se contaría una
    // vez por cada venta del producto)
    const rotacion = await pool.query(`
        SELECT
            (SELECT COALESCE(SUM(pi.cantidad), 0) FROM pedido_items pi
               JOIN pedidos pe ON pi.pedido_id = pe.id
               JOIN productos p ON pi.producto_id = p.id
              WHERE pe.estado <> 'cancelado' AND p.activo = true) AS vendidas,
            (SELECT COALESCE(SUM(stock), 0) FROM productos WHERE activo = true) AS stock_actual
    `);
    const vendidas = Number(rotacion.rows[0].vendidas);
    const stockActual = Number(rotacion.rows[0].stock_actual);
    const rotacionPct = (vendidas + stockActual) > 0 ? Math.round((vendidas / (vendidas + stockActual)) * 100) : 0;

    // Push/pull de todo el catálogo activo (la vista por categoría, solo
    // de Componentes, ya vive en Inventario — aquí es el panorama completo).
    // Se calculan dos estadísticas distintas: cantidad de productos y el
    // valor de inventario que representa cada estrategia (stock x precio).
    const pushPull = await pool.query(`
        SELECT restock, COUNT(*)::int AS total, COALESCE(SUM(stock * precio), 0) AS valor
        FROM productos WHERE activo = true GROUP BY restock
    `);
    const push = Number(pushPull.rows.find((r) => r.restock === 'push')?.total || 0);
    const pull = Number(pushPull.rows.find((r) => r.restock === 'pull')?.total || 0);
    const valorPush = Number(pushPull.rows.find((r) => r.restock === 'push')?.valor || 0);
    const valorPull = Number(pushPull.rows.find((r) => r.restock === 'pull')?.valor || 0);

    // Checklist de madurez: cada punto se calcula de datos reales, no se
    // marca a mano, así que el nivel avanza solo conforme se usa el sistema.
    const conProveedor = await pool.query(`SELECT COUNT(*)::int AS n FROM productos WHERE activo = true AND proveedor_id IS NOT NULL`);
    const movimientos = await pool.query(`SELECT COUNT(*)::int AS n FROM movimientos_inventario`);
    const ordenesUsadas = await pool.query(`SELECT COUNT(*)::int AS n FROM ordenes_compra`);

    const checklist = [
        { clave: 'proveedores', etiqueta: 'Productos con proveedor asignado', cumplido: conProveedor.rows[0].n > 0 },
        { clave: 'movimientos', etiqueta: 'Movimientos de inventario registrados', cumplido: movimientos.rows[0].n > 0 },
        { clave: 'estrategia', etiqueta: 'Estrategia push y pull en uso (no solo una)', cumplido: push > 0 && pull > 0 },
        { clave: 'ordenes', etiqueta: 'Órdenes de compra generadas', cumplido: ordenesUsadas.rows[0].n > 0 },
        { clave: 'reportes', etiqueta: 'Reportes con datos reales de ventas', cumplido: vendidas > 0 },
    ];
    const cumplidos = checklist.filter((c) => c.cumplido).length;
    const est = await estadoNivelScm(cumplidos);
    const nivel = est.nivel;

    res.json({
        stats: stats.rows[0],
        mas_vendidos: masVendidos.rows,
        rotacion_pct: rotacionPct,
        push_pull: { push, pull, valor_push: valorPush, valor_pull: valorPull },
        madurez: { nivel, checklist, cumplidos, total: checklist.length, modo: est.modo, nivel_calculado: est.nivel_calculado, nota: est.nota },
    });
}));

// nivel_scm (campo global, en config_scm): en modo automático es el nivel
// calculado del checklist; el administrador lo puede fijar a mano.
const NIVELES_SCM = ['inicial', 'en_desarrollo', 'optimizado'];
async function estadoNivelScm(cumplidos) {
    const calculado = cumplidos <= 1 ? 'inicial' : cumplidos <= 3 ? 'en_desarrollo' : 'optimizado';
    const cfg = await leerConfigScm(pool);
    const modo = cfg.nivel_scm_modo === 'manual' && NIVELES_SCM.includes(cfg.nivel_scm) ? 'manual' : 'auto';
    if (modo === 'auto' && cfg.nivel_scm !== calculado) {
        await pool.query(`INSERT INTO config_scm (clave, valor) VALUES ('nivel_scm', $1)
                          ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`, [calculado]);
    }
    return { modo, nivel: modo === 'manual' ? cfg.nivel_scm : calculado, nivel_calculado: calculado, nota: modo === 'manual' ? (cfg.nivel_scm_nota || null) : null };
}

// GET /scm/estado: nivel de madurez SCM con su checklist.
app.get('/api/admin/scm/estado', asyncRoute(async (req, res) => {
    const r = await pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM productos WHERE activo = true AND proveedor_id IS NOT NULL) AS con_proveedor,
          (SELECT COUNT(*)::int FROM movimientos_inventario) AS movimientos,
          (SELECT COUNT(*)::int FROM productos WHERE activo = true AND restock = 'push') AS push,
          (SELECT COUNT(*)::int FROM productos WHERE activo = true AND restock = 'pull') AS pull,
          (SELECT COUNT(*)::int FROM ordenes_compra) AS ordenes,
          (SELECT COALESCE(SUM(pi.cantidad),0)::int FROM pedido_items pi JOIN pedidos pe ON pe.id = pi.pedido_id
            WHERE pe.estado <> 'cancelado') AS vendidas`);
    const d = r.rows[0];
    const checklist = [
        { clave: 'proveedores', etiqueta: 'Productos con proveedor asignado', cumplido: d.con_proveedor > 0 },
        { clave: 'movimientos', etiqueta: 'Movimientos de inventario registrados', cumplido: d.movimientos > 0 },
        { clave: 'estrategia', etiqueta: 'Estrategia push y pull en uso (no solo una)', cumplido: d.push > 0 && d.pull > 0 },
        { clave: 'ordenes', etiqueta: 'Órdenes de compra generadas', cumplido: d.ordenes > 0 },
        { clave: 'reportes', etiqueta: 'Reportes con datos reales de ventas', cumplido: d.vendidas > 0 },
    ];
    const cumplidos = checklist.filter((c) => c.cumplido).length;
    res.json({ ...(await estadoNivelScm(cumplidos)), checklist, cumplidos, total: checklist.length });
}));

// PUT /scm/nivel: { modo: 'manual', nivel: 'inicial'|'en_desarrollo'|'optimizado', nota }
// o { modo: 'auto' } para regresar al cálculo automático. Solo admin.
app.put('/api/admin/scm/nivel', requireAdmin, asyncRoute(async (req, res) => {
    const modo = req.body.modo === 'auto' ? 'auto' : 'manual';
    const nivel = String(req.body.nivel || '').toLowerCase().replace(' ', '_');
    if (modo === 'manual' && !NIVELES_SCM.includes(nivel)) {
        return res.status(400).json({ message: 'Nivel no válido (inicial, en_desarrollo u optimizado)' });
    }
    const filas = modo === 'manual'
        ? [['nivel_scm_modo', 'manual'], ['nivel_scm', nivel], ['nivel_scm_nota', String(req.body.nota || '').slice(0, 40)]]
        : [['nivel_scm_modo', 'auto']];
    for (const [clave, valor] of filas) {
        await pool.query(`INSERT INTO config_scm (clave, valor) VALUES ($1, $2)
                          ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`, [clave, valor]);
    }
    res.json({ message: modo === 'manual' ? `Nivel SCM fijado en "${nivel}"` : 'Nivel SCM en cálculo automático', modo, nivel: modo === 'manual' ? nivel : undefined });
}));

// Reportes SCM: rotación por producto (alta / media / baja) y la
// comparativa mensual de pedidos de reposición push vs. pull.
app.get('/api/admin/scm/reportes', asyncRoute(async (req, res) => {
    // Rotación = unidades vendidas / (vendidas + stock actual).
    // Alta >= 15%, media >= 5%, baja < 5%.
    const rot = await pool.query(`
        SELECT p.id, p.nombre, p.stock,
               COALESCE(SUM(pi.cantidad) FILTER (WHERE pe.estado <> 'cancelado'), 0)::int AS vendidas
        FROM productos p
        LEFT JOIN pedido_items pi ON pi.producto_id = p.id
        LEFT JOIN pedidos pe ON pi.pedido_id = pe.id
        WHERE p.activo = true
        GROUP BY p.id
    `);
    const rotacion = { alta: [], media: [], baja: [] };
    rot.rows.forEach((r) => {
        const base = r.vendidas + r.stock;
        const pct = base > 0 ? r.vendidas / base : 0;
        const nivel = pct >= 0.15 ? 'alta' : pct >= 0.05 ? 'media' : 'baja';
        rotacion[nivel].push({ nombre: r.nombre, pct: Math.round(pct * 100) });
    });

    // Pedidos de reposición por mes (últimos 6), según la estrategia del producto.
    const mensual = await pool.query(`
        WITH meses AS (
            SELECT to_char(m, 'YYYY-MM') AS mes
            FROM generate_series(date_trunc('month', CURRENT_DATE) - INTERVAL '5 months',
                                 date_trunc('month', CURRENT_DATE), INTERVAL '1 month') m
        )
        SELECT meses.mes,
               COUNT(oc.id) FILTER (WHERE p.restock = 'push')::int AS push,
               COUNT(oc.id) FILTER (WHERE p.restock = 'pull')::int AS pull,
               COALESCE(SUM(oc.cantidad) FILTER (WHERE p.restock = 'push'), 0)::int AS unidades_push,
               COALESCE(SUM(oc.cantidad) FILTER (WHERE p.restock = 'pull'), 0)::int AS unidades_pull
        FROM meses
        LEFT JOIN ordenes_compra oc ON to_char(oc.fecha_creacion, 'YYYY-MM') = meses.mes AND oc.estado <> 'cancelado'
        LEFT JOIN productos p ON oc.producto_id = p.id
        GROUP BY meses.mes ORDER BY meses.mes
    `);

    const pedidos = await pool.query(`
        SELECT
            COUNT(*) FILTER (WHERE estado = 'en_proceso')::int AS en_proceso,
            COUNT(*) FILTER (WHERE estado = 'pendiente')::int AS pendientes,
            COUNT(*) FILTER (WHERE estado = 'recibido')::int AS surtidos,
            COUNT(*) FILTER (WHERE notas LIKE 'Generada automáticamente%')::int AS automaticos
        FROM ordenes_compra
    `);

    res.json({ rotacion, mensual: mensual.rows, pedidos: pedidos.rows[0] });
}));

// Solo el equipo interno ve a los proveedores (datos de contacto).
app.get('/api/proveedores', requireUsuario, asyncRoute(async (req, res) => {
    const result = await pool.query('SELECT * FROM proveedores WHERE activo = true ORDER BY nombre ASC');
    res.json(result.rows);
}));

// =========================================================
// ADMIN: PROVEEDORES
// Base de la estrategia de reabastecimiento: cada proveedor
// tiene un tiempo de entrega (días) que, junto con el stock
// mínimo del producto, define qué tan pronto hay que reordenar.
// =========================================================
app.get('/api/admin/proveedores', asyncRoute(async (req, res) => {
    const result = await pool.query(`
        SELECT pr.*, COUNT(p.id)::int AS productos_asociados
        FROM proveedores pr
        LEFT JOIN productos p ON p.proveedor_id = pr.id AND p.activo = true
        GROUP BY pr.id
        ORDER BY pr.nombre ASC
    `);
    res.json(result.rows);
}));

app.post('/api/admin/proveedores', asyncRoute(async (req, res) => {
    const { nombre, contacto, email, telefono, direccion, tiempo_entrega_dias } = req.body;
    if (!nombre) return res.status(400).json({ message: 'El nombre es obligatorio' });
    const result = await pool.query(
        `INSERT INTO proveedores (nombre, contacto, email, telefono, direccion, tiempo_entrega_dias)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [nombre, contacto || null, email || null, telefono || null, direccion || null, tiempo_entrega_dias || 7]
    );
    res.status(201).json(result.rows[0]);
}));

app.put('/api/admin/proveedores/:id', asyncRoute(async (req, res) => {
    const { nombre, contacto, email, telefono, direccion, tiempo_entrega_dias, activo } = req.body;
    const result = await pool.query(
        `UPDATE proveedores SET
            nombre = COALESCE($1, nombre), contacto = COALESCE($2, contacto),
            email = COALESCE($3, email), telefono = COALESCE($4, telefono),
            tiempo_entrega_dias = COALESCE($5, tiempo_entrega_dias), activo = COALESCE($6, activo),
            direccion = COALESCE($7, direccion)
         WHERE id = $8 RETURNING *`,
        [nombre, contacto, email, telefono, tiempo_entrega_dias, activo, direccion, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ message: 'Proveedor no encontrado' });
    res.json(result.rows[0]);
}));

app.delete('/api/admin/proveedores/:id', asyncRoute(async (req, res) => {
    const enUso = await pool.query('SELECT id FROM productos WHERE proveedor_id = $1 LIMIT 1', [req.params.id]);
    if (enUso.rows.length > 0) {
        await pool.query('UPDATE proveedores SET activo = false WHERE id = $1', [req.params.id]);
        return res.json({ message: 'El proveedor abastece productos existentes; se desactivó en lugar de eliminarlo' });
    }
    await pool.query('DELETE FROM proveedores WHERE id = $1', [req.params.id]);
    res.json({ message: 'Proveedor eliminado' });
}));

// =========================================================
// ADMIN: PEDIDOS
// =========================================================

app.get('/api/admin/pedidos', asyncRoute(async (req, res) => {
    const { estado } = req.query;
    const cond = estado && estado !== 'Todos' ? 'WHERE p.estado = $1' : '';
    const values = estado && estado !== 'Todos' ? [estado] : [];
    const result = await pool.query(`
        SELECT p.*, COALESCE(c.nombre, 'Cliente eliminado') AS cliente_nombre, c.correo AS cliente_correo
        FROM pedidos p LEFT JOIN clientes c ON p.cliente_id = c.id
        ${cond} ORDER BY p.fecha_pedido DESC
    `, values);
    res.json(result.rows);
}));

// Detalle completo de un pedido para gestionarlo desde cualquier panel
// (CRM, ERP o SCM): partidas, garantías, datos del cliente (CRM) y los
// movimientos de inventario que generó (SCM).
const detallePedido = asyncRoute(async (req, res) => {
    const p = await pool.query(`
        SELECT p.*, u.nombre AS registrado_por,
               COALESCE(c.nombre, 'Cliente eliminado') AS cliente_nombre, c.correo AS cliente_correo, c.telefono AS cliente_telefono,
               c.empresa AS cliente_empresa, c.ciudad AS cliente_ciudad, c.etapa_crm AS cliente_etapa, c.puntos AS cliente_puntos,
               COALESCE(m.total_compras, 0)::int AS cliente_compras, COALESCE(m.valor_total_compras, 0) AS cliente_valor
        FROM pedidos p
        LEFT JOIN clientes c ON p.cliente_id = c.id
        LEFT JOIN metricas_clientes m ON m.cliente_id = c.id
        LEFT JOIN usuarios u ON p.vendedor_id = u.id
        WHERE p.id = $1`, [req.params.id]);
    if (p.rows.length === 0) return res.status(404).json({ message: 'Pedido no encontrado' });
    const pedido = p.rows[0];
    const items = await pool.query(
        `SELECT pi.*, pr.nombre, pr.stock, pr.stock_minimo FROM pedido_items pi JOIN productos pr ON pi.producto_id = pr.id WHERE pi.pedido_id = $1`,
        [pedido.id]
    );
    const garantias = await pool.query(
        `SELECT g.folio, g.plan, g.meses, g.estado, pr.nombre AS producto FROM garantias g
         LEFT JOIN productos pr ON pr.id = g.producto_id WHERE g.pedido_id = $1 ORDER BY g.id`, [pedido.id]
    );
    // Movimientos que este pedido generó (la venta lleva el folio en el
    // motivo; las de la tienda antiguas dicen solo "Venta en línea").
    const movimientos = await pool.query(`
        SELECT COALESCE(m.fecha_movimiento, m.fecha) AS fecha, m.tipo, m.cantidad, m.motivo, pr.nombre AS producto_nombre, us.nombre AS usuario_nombre
        FROM movimientos_inventario m
        JOIN productos pr ON pr.id = m.producto_id
        LEFT JOIN usuarios us ON us.id = m.usuario_id
        WHERE m.motivo LIKE '%' || $1 || '%'
        ORDER BY COALESCE(m.fecha_movimiento, m.fecha), m.id`, [pedido.numero_orden]);
    const procesos = await pool.query(`
        SELECT pe.fecha, pe.paso, pe.descripcion, pe.automatico, us.nombre AS usuario_nombre
        FROM procesos_erp pe LEFT JOIN usuarios us ON us.id = pe.usuario_id
        WHERE pe.pedido_id = $1 ORDER BY pe.fecha, pe.id`, [pedido.id]);
    res.json({ ...pedido, items: items.rows, garantias: garantias.rows, movimientos: movimientos.rows, procesos: procesos.rows });
});
app.get('/api/admin/pedidos/:id', detallePedido);
app.get('/api/admin/erp/ordenes/:id', detallePedido);

const cambiarEstadoPedido = asyncRoute(async (req, res) => {
    const { estado } = req.body;
    const validos = ['pendiente', 'confirmado', 'procesando', 'enviado', 'entregado', 'cancelado'];
    if (!validos.includes(estado)) return res.status(400).json({ message: 'Estado no válido' });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const pr = await client.query('SELECT * FROM pedidos WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (pr.rows.length === 0) throw Object.assign(new Error('Pedido no encontrado'), { status: 404 });
        const pedido = pr.rows[0];
        if (pedido.estado === estado) throw new Error(`El pedido ya está en "${estado}"`);
        if (pedido.estado === 'cancelado') throw new Error('El pedido está cancelado; la cancelación es definitiva');

        // Cancelar desde el panel deshace stock, garantías, puntos y métricas
        // (igual que cuando cancela el cliente).
        if (estado === 'cancelado') {
            const motivoCancel = String(req.body.motivo || '').trim().slice(0, 300);
            if (pedido.pago_estado === 'pagado' && motivoCancel.length < 5) {
                throw new Error('Escribe el motivo de la cancelación (el pedido ya estaba pagado)');
            }
            const r = await cancelarPedido(client, pedido, { usuarioId: req.usuario.id });
            await auditar(client, req, { accion: 'pedido_cancelado', entidad: 'pedido', entidad_id: pedido.numero_orden,
                antes: { estado: pedido.estado, pago_estado: pedido.pago_estado, total: pedido.total }, despues: { estado: 'cancelado' }, motivo: motivoCancel || null });
            await registrarProceso(client, pedido.id, 'cancelacion',
                `Orden cancelada: stock regresado al inventario${r.canjeados ? `, ${r.canjeados} puntos devueltos` : ''}${r.ganados ? `, ${r.ganados} puntos retirados` : ''}`,
                { usuarioId: req.usuario.id, automatico: false });
            await client.query('COMMIT');
            liberarGuiaEnvia(pedido.id);
            return res.json({
                message: `Pedido cancelado: stock regresado (${r.productos} producto${r.productos === 1 ? '' : 's'})` +
                    (r.canjeados ? `, ${r.canjeados} puntos devueltos` : '') + (r.ganados ? `, ${r.ganados} puntos retirados` : '') +
                    (r.reembolso_paypal ? `, ${formatoMXN(r.reembolso_paypal.monto)} reembolsados en PayPal` : ''),
            });
        }
        // "Pendiente" significa esperando pago: no se regresa ahí, y no se
        // avanza sin cobrar (para eso está "Marcar pago recibido").
        if (estado === 'pendiente') throw new Error('Un pedido no puede regresar a "pendiente" una vez confirmado');
        if (pedido.pago_estado !== 'pagado') throw new Error('Primero registra el pago del pedido ("Marcar pago recibido")');
        // Los estados solo avanzan: un pedido enviado no "regresa" a preparación
        // (evita reescribir la historia de un envío).
        const ORDEN = ['confirmado', 'procesando', 'enviado', 'entregado'];
        if (ORDEN.indexOf(estado) <= ORDEN.indexOf(pedido.estado)) {
            throw new Error(`Un pedido "${pedido.estado}" no puede regresar a "${estado}"`);
        }
        const { guia, transportista } = leerGuia(req.body);
        if (guia) respetarPaqueteria(req, pedido, transportista);
        // Un pedido con dirección de envío no sale sin guía: el cliente la
        // necesita para ver dónde viene su paquete (aviso y correo).
        // Tampoco se salta a "entregado" sin ella (solo se dejan cerrar los
        // pedidos viejos que ya estaban enviados sin guía).
        if ((estado === 'enviado' || (estado === 'entregado' && pedido.estado !== 'enviado')) && pedido.direccion_envio && !(guia || pedido.numero_guia)) {
            throw new Error('Escribe la paquetería y el número de guía: el cliente los recibe para rastrear su pedido');
        }
        if (guia || transportista) {
            if (guia && await envioActivo(client, pedido.id)) throw new Error('Este pedido ya tiene una guía generada con la paquetería; cancélala antes de escribir otra');
            await client.query(`UPDATE pedidos SET numero_guia = COALESCE(NULLIF($2, ''), numero_guia), transportista = COALESCE(NULLIF($3, ''), transportista),
                                 rastreo_url = CASE WHEN NULLIF($2, '') IS NULL THEN rastreo_url ELSE NULL END WHERE id = $1`,
                [pedido.id, guia, transportista]);
        }

        const campoFecha = estado === 'enviado' ? ', fecha_envio = COALESCE(fecha_envio, CURRENT_TIMESTAMP)'
            : estado === 'entregado' ? ', fecha_entrega = CURRENT_TIMESTAMP'
            : estado === 'confirmado' ? ', fecha_confirmacion = COALESCE(fecha_confirmacion, CURRENT_TIMESTAMP)' : '';
        const result = await client.query(
            `UPDATE pedidos SET estado = $1 ${campoFecha} WHERE id = $2 RETURNING *`,
            [estado, req.params.id]
        );
        await registrarProceso(client, pedido.id, 'estado', `Estado: ${pedido.estado} → ${estado}`,
            { usuarioId: req.usuario.id, automatico: false });
        if (estado === 'entregado') await emitirGarantiasBase(client, pedido.id);
        await auditar(client, req, { accion: 'pedido_estado', entidad: 'pedido', entidad_id: pedido.numero_orden,
            antes: { estado: pedido.estado }, despues: { estado, ...(result.rows[0].numero_guia ? { guia: result.rows[0].numero_guia } : {}) } });
        await client.query('COMMIT');
        res.json({ message: 'Estado actualizado', pedido: result.rows[0] });
    } catch (e) {
        await client.query('ROLLBACK');
        res.status(e.status || 400).json({ message: seg.mensajeSeguro(e) });
    } finally {
        client.release();
    }
});
app.put('/api/admin/pedidos/:id/estado', cambiarEstadoPedido);
app.put('/api/admin/erp/ordenes/:id/estado', cambiarEstadoPedido);

// Guía de envío: paquetería (de la lista de paqueterias.js, o el nombre si
// es "otra") y número. Se limpia a letras, números y guiones.
function leerGuia(body = {}) {
    const guia = String(body.numero_guia || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 50);
    const p = Paqueterias.buscar(body.paqueteria);
    let transportista = p && p.id !== 'otra' ? p.nombre : String(body.transportista || '').trim().slice(0, 100);
    if (!transportista && body.transportista) transportista = String(body.transportista).trim().slice(0, 100);
    if (guia && guia.length < 6) throw new Error('El número de guía parece incompleto (mínimo 6 caracteres)');
    if (guia && !transportista) throw new Error('Elige la paquetería de la guía');
    return { guia, transportista };
}

// Guía capturada a mano: si el cliente eligió (y pagó) una paquetería, es esa.
// Solo un administrador puede registrar otra.
function respetarPaqueteria(req, pedido, transportista) {
    if (!pedido.envio_carrier || (req.usuario && req.usuario.rol === 'admin')) return;
    const suya = Paqueterias.buscar(pedido.envio_carrier);
    const esta = Paqueterias.buscar(transportista);
    if (suya && (!esta || esta.id !== suya.id)) throw new Error(`El cliente eligió ${suya.nombre}: la guía debe ser de esa paquetería. Solo un administrador puede usar otra.`);
}

// Avisa al cliente (campana y correo) la guía de un pedido ya enviado:
// cuando se agrega después de marcarlo enviado o se corrige.
async function avisarGuia(pedidoId, { corregida = false } = {}) {
    const r = await pool.query(
        `SELECT pe.id, pe.numero_orden, pe.numero_guia, pe.transportista, pe.rastreo_url, c.id AS cliente_id, c.nombre, c.correo, c.token_baja,
                COALESCE((c.preferencias->>'estado_pedidos')::boolean, TRUE) AS quiere, (${CLIENTE_AVISABLE}) AS avisable
         FROM pedidos pe JOIN clientes c ON c.id = pe.cliente_id WHERE pe.id = $1`, [pedidoId]);
    const p = r.rows[0];
    if (!p || !p.numero_guia) return;
    const ras = Paqueterias.rastreo(p.transportista, p.numero_guia, p.rastreo_url);
    const titulo = corregida ? 'Actualizamos la guía de tu pedido' : 'Ya tienes la guía de tu pedido';
    await notificarCliente(pool, p.cliente_id, { categoria: 'pedido', titulo,
        cuerpo: `${p.numero_orden} · ${ras.nombre}, guía ${ras.guia}`, url: `/pedidos.html?pedido=${p.id}` });
    if (!p.avisable || !p.quiere) return;
    const det = await detallePedidoCorreo(p.id);
    await enviarCorreo(pool, {
        para: p.correo, tipo: 'pedido', cliente_id: p.cliente_id, pedido_id: p.id, notificar: false,
        asunto: `${titulo} · ${p.numero_orden}`,
        cuerpo: `Hola ${p.nombre.split(' ')[0]}:\n\n${titulo} ${p.numero_orden}.\nPaquetería: ${ras.nombre}\nNúmero de guía: ${ras.guia}\n${textoRastreo(ras)}\n\n${det.texto}`,
        extraHtml: det.html,
        boton: botonRastreo(ras, p.id),
        bajaUrl: bajaUrlDe(null, p.token_baja, 'estado_pedidos'),
    });
}
const textoRastreo = (ras) => ras.directo ? (String(ras.url).startsWith('/') ? 'Con el botón de abajo ves en tu cuenta por dónde va tu paquete.' : 'Con el botón de abajo ves en la página de la paquetería dónde viene tu paquete.')
    : ras.url ? `Copia el número de guía y pégalo en la página de rastreo de ${ras.nombre}: ${ras.url}`
    : `Rastréalo con ese número en la página de ${ras.nombre}.`;
// Enlaces propios ("/pedidos.html?...") llevan la dirección de la tienda en el correo.
const urlAbsoluta = (u) => (String(u || '').startsWith('/') ? urlBase(null) + u : u);
const botonRastreo = (ras, pedidoId) => ras && ras.url
    ? { texto: 'Rastrear mi paquete', url: urlAbsoluta(ras.url) }
    : { texto: 'Ver mi pedido', url: `${urlBase(null)}/pedidos.html?pedido=${pedidoId}` };

// Agregar o corregir la guía sin cambiar el estado (p. ej. se marcó enviado
// sin ella, o hubo un error de dedo). Si el pedido ya va en camino, el
// cliente recibe el aviso y el correo con la guía nueva.
const guardarGuia = asyncRoute(async (req, res) => {
    const client = await pool.connect();
    let avisar = null;
    try {
        await client.query('BEGIN');
        const pr = await client.query('SELECT * FROM pedidos WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!pr.rows[0]) throw Object.assign(new Error('Pedido no encontrado'), { status: 404 });
        const pedido = pr.rows[0];
        if (!['procesando', 'enviado'].includes(pedido.estado)) {
            throw new Error(pedido.estado === 'entregado' ? 'El pedido ya se entregó; su guía ya no cambia' : 'La guía se captura cuando el pedido está en preparación o enviado');
        }
        const { guia, transportista } = leerGuia(req.body);
        if (!guia) throw new Error('Escribe el número de guía');
        if (guia === pedido.numero_guia && transportista === pedido.transportista) throw new Error('La guía no cambió');
        respetarPaqueteria(req, pedido, transportista);
        if (await envioActivo(client, pedido.id)) throw new Error('Esta guía la generó la paquetería: cancélala antes de escribir otra');
        await client.query('UPDATE pedidos SET numero_guia = $2, transportista = $3, rastreo_url = NULL WHERE id = $1', [pedido.id, guia, transportista]);
        await registrarProceso(client, pedido.id, 'envio', `Guía ${pedido.numero_guia ? 'corregida' : 'registrada'}: ${transportista} ${guia}`,
            { usuarioId: req.usuario.id, automatico: false });
        await auditar(client, req, { accion: 'pedido_guia', entidad: 'pedido', entidad_id: pedido.numero_orden,
            antes: { guia: pedido.numero_guia, transportista: pedido.transportista }, despues: { guia, transportista } });
        await client.query('COMMIT');
        if (pedido.estado === 'enviado' && pedido.cliente_id) avisar = { corregida: !!pedido.numero_guia };
        res.json({ message: avisar ? 'Guía guardada; le avisamos al cliente' : 'Guía guardada; el cliente la verá al marcar el pedido como enviado' });
    } catch (e) {
        await client.query('ROLLBACK');
        return res.status(e.status || 400).json({ message: seg.mensajeSeguro(e) });
    } finally {
        client.release();
    }
    if (avisar) avisarGuia(Number(req.params.id), avisar).catch((e) => console.error('Aviso de guía:', e.message));
});
app.put('/api/admin/pedidos/:id/guia', guardarGuia);
app.put('/api/admin/erp/ordenes/:id/guia', guardarGuia);

// ---------------------------------------------------------
// GUÍAS CON LA PAQUETERÍA (Envia.com)
// El equipo cotiza con varias paqueterías, elige servicio y genera la guía
// sin salir del gestor del pedido: queda la etiqueta en PDF para pegarla en
// la caja y el número de guía se guarda en el pedido como si se hubiera
// capturado a mano (el cliente la recibe igual en su cuenta y por correo).
// El recorrido del paquete se consulta a Envia y se guarda (como mucho una
// consulta cada RASTREO_MIN minutos por guía).
// ---------------------------------------------------------
const RASTREO_MIN = 10;
// Recorrido dentro de la tienda (cuando la paquetería no da una página que abra).
const rastreoPropio = (pedidoId) => `/pedidos.html?pedido=${Number(pedidoId)}&recorrido=1`;
// Como asyncRoute, pero los avisos de validación y de la paquetería llegan
// al panel con su mensaje (no como "error interno").
const rutaEnvio = (fn) => asyncRoute(async (req, res, next) => {
    try { await fn(req, res, next); } catch (e) {
        if (res.headersSent) return;
        if (e.publico || (e.constructor === Error && !e.code)) return res.status(e.status || 400).json({ message: e.message });
        throw e;
    }
});
const ESTADO_ENVIO = { creada: 'Guía creada, esperando recolección', camino: 'En camino', reparto: 'En reparto', entregado: 'Entregado',
    incidencia: 'Con incidencia', regresa: 'Regresa al remitente', cancelada: 'Guía cancelada' };
const estadoEnvioTexto = (s) => ESTADO_ENVIO[envia.claseEstado(s)] || s || null;
const nombrePaqueteria = (carrier) => { const p = Paqueterias.buscar(carrier); return p && p.id !== 'otra' ? p.nombre : String(carrier || '').toUpperCase(); };

// Guía vigente del pedido. No cuentan las que están por cancelarse ni las de
// un cambio por devolución (esas van con su devolución).
async function envioActivo(db, pedidoId) {
    const r = await db.query(`SELECT * FROM envios_paqueteria WHERE pedido_id = $1 AND devolucion_id IS NULL AND NOT cancelada AND NOT cancelacion_pendiente
                              ORDER BY id DESC LIMIT 1`, [pedidoId]);
    return r.rows[0] || null;
}
// Todos los números de una guía (uno por caja cuando la paquetería los separa).
const guiasDeEnvio = (e) => [...new Set([e.guia, ...(Array.isArray(e.guias) ? e.guias : [])].filter(Boolean))];

// Guarda la guía que acaba de dar la paquetería.
async function guardarEnvio(db, { pedidoId, devolucionId = null, g, servicioNombre, destino, cajas, usuarioId, porCancelar = false }) {
    const r = await db.query(
        `INSERT INTO envios_paqueteria (pedido_id, devolucion_id, modo, carrier, servicio, servicio_nombre, guia, guias, etiqueta_url, rastreo_url, costo, moneda,
                                        destino, paquete, estado, creado_por, cancelacion_pendiente)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'Created',$15,$16) RETURNING *`,
        [pedidoId, devolucionId, envia.CFG.modo, g.carrier, g.servicio, servicioNombre, g.guia, JSON.stringify(g.guias || [g.guia]), g.etiqueta_url, g.rastreo_url,
            g.precio, g.moneda, JSON.stringify(destino || {}), JSON.stringify(cajas || []), usuarioId, porCancelar]);
    return r.rows[0];
}
// La guía se generó pero no se pudo guardar en el pedido (p. ej. lo cancelaron
// en ese momento): queda registrada y se cancela en la paquetería.
async function descartarGuia(datos) {
    try { await intentarCancelarGuia(await guardarEnvio(pool, { ...datos, porCancelar: true })); }
    catch (e) {
        console.error(`Guía ${datos.g.guia} sin pedido:`, e.message);
        envia.cancelar(datos.g.carrier, datos.g.guia).catch((e2) => console.error(`Guía ${datos.g.guia}: CANCÉLALA a mano en Envia.com (${e2.message})`));
    }
}

// Cancela en la paquetería la guía de un pedido cancelado. Solo se marca
// cancelada si la paquetería lo confirma: si falla queda "por cancelar", se
// reintenta cada CANCELAR_REINTENTO_MIN minutos y el equipo recibe un aviso
// (en producción una guía sin cancelar se cobra).
const CANCELAR_REINTENTO_MIN = 30;
const CANCELAR_INTENTOS = 48;
const cancelandoGuias = new Set();
async function intentarCancelarGuia(e) {
    if (cancelandoGuias.has(e.id)) return { ok: false, motivo: 'ya se está cancelando' };
    cancelandoGuias.add(e.id);
    const nombre = `${e.guia} (${nombrePaqueteria(e.carrier)})`;
    try {
        let reembolso = null;
        try {
            exigirEnvia();
            if (e.modo !== envia.CFG.modo) throw new Error(`la guía es de ${e.modo} y el servidor está en ${envia.CFG.modo}`);
            for (const g of guiasDeEnvio(e)) {
                const c = await envia.cancelar(e.carrier, g);
                if (c.reembolso) reembolso = (reembolso || 0) + c.reembolso;
            }
        } catch (err) {
            const u = await pool.query(`UPDATE envios_paqueteria SET cancelacion_pendiente = TRUE, cancelacion_error = $2, cancelacion_intentos = cancelacion_intentos + 1,
                                               cancelacion_ultimo = CURRENT_TIMESTAMP WHERE id = $1 AND NOT cancelada RETURNING cancelacion_intentos`, [e.id, String(err.message).slice(0, 300)]);
            console.error(`Guía ${nombre}: no se canceló en la paquetería (${err.message})`);
            if (u.rows[0] && u.rows[0].cancelacion_intentos === 1) {
                await registrarProceso(pool, e.pedido_id, 'envio', `La guía ${nombre} NO se pudo cancelar en la paquetería: ${err.message}. Se reintenta sola`);
                await avisarEquipoEnvio(e.pedido_id, `Guía por cancelar: ${e.guia}`, `${nombrePaqueteria(e.carrier)} no la canceló y se podría cobrar. Se reintenta sola; revísala en Envia.com`);
            }
            return { ok: false, motivo: err.message };
        }
        await pool.query(`UPDATE envios_paqueteria SET cancelada = TRUE, cancelada_fecha = CURRENT_TIMESTAMP, cancelacion_pendiente = FALSE, cancelacion_error = NULL WHERE id = $1`, [e.id]);
        await registrarProceso(pool, e.pedido_id, 'envio', `Guía ${nombre} cancelada en la paquetería${reembolso ? `; se reembolsaron ${formatoMXN(reembolso)}` : ''}`);
        return { ok: true, reembolso };
    } finally { cancelandoGuias.delete(e.id); }
}
async function avisarEquipoEnvio(pedidoId, titulo, cuerpo, url = null) {
    const p = (await pool.query('SELECT numero_orden FROM pedidos WHERE id = $1', [pedidoId])).rows[0] || {};
    await notif.crear([{ categoria: 'envios', titulo: `${titulo} · ${p.numero_orden || ''}`.slice(0, 160), cuerpo, url,
        urls: url ? undefined : [['pedidos', `/admin/pedidos.html?open=${pedidoId}`], ['ordenes-erp', `/admin/ordenes-erp.html?open=${pedidoId}`], ['ordenes-compra', `/admin/ordenes-compra.html`]] }])
        .catch((e) => console.error('Aviso de envío:', e.message));
}

// Al cancelar un pedido se cancela también su guía (si la paquetería aún no
// recogió el paquete). Va después del COMMIT y no detiene la cancelación.
function liberarGuiaEnvia(pedidoId) {
    (async () => {
        const e = await envioActivo(pool, pedidoId);
        if (e) await intentarCancelarGuia(e);
    })().catch((err) => console.error('Cancelar guía del pedido:', err.message));
}
// Cada minuto: guías de pedidos cancelados que siguen vivas en la paquetería.
async function reintentarCancelaciones() {
    if (!envia.configurado()) return;
    const r = await pool.query(
        `SELECT e.* FROM envios_paqueteria e JOIN pedidos p ON p.id = e.pedido_id
         WHERE NOT e.cancelada AND e.modo = $1 AND e.cancelacion_intentos < $2
           AND (e.cancelacion_pendiente OR (p.estado = 'cancelado' AND e.devolucion_id IS NULL))
           AND (e.cancelacion_ultimo IS NULL OR e.cancelacion_ultimo < CURRENT_TIMESTAMP - ($3 || ' minutes')::interval)
         ORDER BY e.cancelacion_ultimo NULLS FIRST LIMIT 5`, [envia.CFG.modo, CANCELAR_INTENTOS, String(CANCELAR_REINTENTO_MIN)]);
    for (const e of r.rows) await intentarCancelarGuia(e);
}

// Propuesta de destino para la guía a partir del cliente y de la dirección
// del pedido (si coincide con una de sus direcciones guardadas se toman sus
// campos; si no, se separa el texto "calle número, colonia, ciudad, estado, CP").
async function destinoSugerido(pedido) {
    const c = pedido.cliente_id ? (await pool.query('SELECT nombre, correo, telefono FROM clientes WHERE id = $1', [pedido.cliente_id])).rows[0] || {} : {};
    const texto = String(pedido.direccion_envio || '');
    const d = { nombre: c.nombre || '', correo: c.correo || '', telefono: envia.telefono(c.telefono || ''), calle: '', numero: '', colonia: '', ciudad: '', estado: '', cp: '', referencias: '' };
    // Lo que el cliente capturó al elegir paquetería en el carrito, campo por campo.
    const e = pedido.envio_destino;
    if (e && e.cp) {
        for (const k of ['calle', 'numero', 'colonia', 'ciudad', 'cp', 'referencias']) if (e[k]) d[k] = String(e[k]);
        if (e.estado) d.estado = envia.codigoEstado(e.estado);
        if (e.nombre) d.nombre = e.nombre;
        if (envia.telefono(e.telefono).length === 10) d.telefono = envia.telefono(e.telefono);
        if (d.calle && d.numero && d.colonia) return d;
    }
    const delPedido = e && e.cp ? { ...d } : null;
    let guardada = null;
    if (pedido.cliente_id && texto) {
        const dirs = (await pool.query('SELECT * FROM direcciones WHERE cliente_id = $1', [pedido.cliente_id])).rows;
        // Sin acentos, puntos ni "No." / "int." / "Col.": la misma dirección
        // se reconoce aunque el cliente la haya reescrito por campos después.
        const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ')
            .replace(/\b(no|num|int|interior|col|colonia)\b/g, ' ').replace(/\s+/g, ' ').trim();
        guardada = dirs.find((x) => norm([lineaCalle(x), x.ciudad, x.estado, x.codigo_postal].filter(Boolean).join(', ')) === norm(texto))
            || dirs.find((x) => x.calle && norm(texto).startsWith(norm([x.calle, x.numero].filter(Boolean).join(' '))));
    }
    const partes = (guardada ? String(guardada.calle) : texto).split(',').map((s) => s.trim()).filter(Boolean);
    let interior = '';
    if (guardada && guardada.numero) {
        d.calle = guardada.calle; d.numero = guardada.numero; partes.length = 0;
    } else {
        const x = separarCalle(partes.shift() || '');
        d.calle = x.calle; d.numero = x.numero; interior = x.interior;   // Envia no tiene campo de interior: va en las referencias
    }
    if (guardada) {
        d.colonia = guardada.colonia || partes.join(', ');
        d.ciudad = guardada.ciudad || '';
        d.estado = envia.codigoEstado(guardada.estado);
        d.cp = String(guardada.codigo_postal || '').replace(/\D/g, '').slice(0, 5);
        if (guardada.destinatario) d.nombre = guardada.destinatario;
        if (guardada.telefono) d.telefono = envia.telefono(guardada.telefono) || d.telefono;
        d.referencias = String(guardada.referencias || '').slice(0, 120);
    } else {
        const cp = texto.match(/\b(\d{5})\b/);
        if (cp) d.cp = cp[1];
        const resto = partes.filter((p) => !/^\d{5}$/.test(p) && !/^c\.?\s?p\.?\s*\d{5}$/i.test(p));
        const ciudad = d.ciudad.toLowerCase();
        // De atrás hacia adelante: estado, ciudad y lo demás es la colonia.
        if (resto.length && envia.codigoEstado(resto[resto.length - 1])) d.estado = envia.codigoEstado(resto.pop());
        // Si solo queda un dato y no se sabe la ciudad, es la ciudad: la colonia
        // se deja vacía para pedirla (nunca se pone la ciudad como colonia).
        if (resto.length >= 2 || (resto.length && (!ciudad || resto[resto.length - 1].toLowerCase() === ciudad))) d.ciudad = resto.pop();
        d.colonia = resto.join(', ');
    }
    // Lo que sí venía en el pedido manda sobre la dirección guardada.
    if (delPedido) {
        for (const k of ['colonia', 'ciudad', 'estado', 'cp', 'referencias']) if (delPedido[k]) d[k] = delPedido[k];
        if (e.nombre) d.nombre = delPedido.nombre;
        if (envia.telefono(e.telefono).length === 10) d.telefono = delPedido.telefono;
        if (e.calle && e.numero) { d.calle = delPedido.calle; d.numero = delPedido.numero; interior = ''; }
    }
    if (interior) d.referencias = [interior, d.referencias].filter(Boolean).join(', ').slice(0, 120);
    return d;
}

// Cajas del pedido con el peso y medidas de sus productos (como en el carrito).
async function cajasDelPedido(pedidoId) {
    const r = await pool.query(`SELECT pi.cantidad, p.peso_kg, p.largo_cm, p.ancho_cm, p.alto_cm, p.tipo_componente, c.nombre AS categoria
                                FROM pedido_items pi JOIN productos p ON p.id = pi.producto_id LEFT JOIN categorias c ON c.id = p.categoria_id
                                WHERE pi.pedido_id = $1`, [pedidoId]);
    return r.rows.length ? cajasDeProductos(r.rows) : null;
}

const contenidoPedido = async (pedidoId) => {
    const r = await pool.query(`SELECT p.nombre, pi.cantidad FROM pedido_items pi JOIN productos p ON p.id = pi.producto_id WHERE pi.pedido_id = $1 ORDER BY pi.subtotal DESC`, [pedidoId]);
    const n = r.rows.reduce((a, x) => a + Number(x.cantidad), 0);
    return { texto: r.rows.length ? `${r.rows[0].nombre}${n > 1 ? ` y ${n - 1} pieza${n - 1 === 1 ? '' : 's'} más` : ''}`.slice(0, 60) : 'Equipo de cómputo', piezas: n };
};

async function pedidoParaGuia(id) {
    const r = await pool.query('SELECT * FROM pedidos WHERE id = $1', [id]);
    if (!r.rows[0]) throw Object.assign(new Error('Pedido no encontrado'), { status: 404 });
    return r.rows[0];
}
function validarPedidoParaGuia(p) {
    if (p.estado === 'cancelado') throw new Error('El pedido está cancelado');
    if (p.estado === 'entregado') throw new Error('El pedido ya se entregó');
    if (p.pago_estado !== 'pagado' || p.estado === 'pendiente') throw new Error('Primero registra el pago del pedido');
    if (!p.direccion_envio) throw new Error('El pedido no tiene dirección de envío');
}
function exigirEnvia() {
    if (!envia.configurado()) throw Object.assign(new Error(`Las guías automáticas no están configuradas (falta en el .env: ${envia.faltantes().join(', ')})`), { status: 503, publico: true });
}

// Datos para la ventana "Generar guía": destino propuesto, caja por
// defecto, paqueterías y la guía activa (si ya hay una).
app.get('/api/admin/pedidos/:id/envia', rutaEnvio(async (req, res) => {
    const p = await pedidoParaGuia(req.params.id);
    const e = await envioActivo(pool, p.id);
    const cont = await contenidoPedido(p.id);
    const destino = await destinoSugerido(p);
    const pend = (await pool.query(`SELECT * FROM envios_paqueteria WHERE pedido_id = $1 AND cancelacion_pendiente AND NOT cancelada ORDER BY id DESC LIMIT 1`, [p.id])).rows[0];
    res.json({
        activo: envia.configurado(),
        modo: envia.CFG.modo,
        faltantes: envia.configurado() ? [] : envia.faltantes(),
        paqueterias: envia.CFG.paqueterias.map((id) => ({ id, nombre: nombrePaqueteria(id) })),
        estados: envia.ESTADOS,
        destino,
        faltan: envia.faltaDestino(destino),
        paquete: { ...envia.CFG.paquete },
        valor: Number(p.subtotal) || 0,
        contenido: cont.texto,
        cajas: await cajasDelPedido(p.id) || [{ ...envia.CFG.paquete, piezas: cont.piezas }],
        por_cancelar: pend ? { guia: pend.guia, paqueteria: nombrePaqueteria(pend.carrier), error: pend.cancelacion_error, intentos: pend.cancelacion_intentos, ultimo: pend.cancelacion_ultimo } : null,
        eleccion: p.envio_carrier ? { carrier: p.envio_carrier, servicio: p.envio_servicio, nombre: p.envio_servicio_nombre,
            entrega: p.envio_entrega, sucursal: p.envio_sucursal, costo: p.envio_costo_paqueteria, cobrado: Number(p.envio) } : null,
        envio: e ? { carrier: e.carrier, paqueteria: nombrePaqueteria(e.carrier), servicio: e.servicio_nombre || e.servicio, guia: e.guia, guias: guiasDeEnvio(e),
            costo: e.costo, moneda: e.moneda, etiqueta_url: e.etiqueta_url, rastreo_url: e.rastreo_url, fecha: e.fecha } : null,
    });
}));

// Ciudad, estado y colonias de un código postal (para llenar el destino).
app.get('/api/admin/envios/cp/:cp', rutaEnvio(async (req, res) => {
    res.json(await envia.codigoPostal(req.params.cp));
}));

app.post('/api/admin/pedidos/:id/envia/cotizar', rutaEnvio(async (req, res) => {
    exigirEnvia();
    const p = await pedidoParaGuia(req.params.id);
    validarPedidoParaGuia(p);
    const cont = await contenidoPedido(p.id);
    const r = await envia.cotizar({ destino: req.body.destino, paquete: req.body.paquete || await cajasDelPedido(p.id), contenido: cont.texto, valor: p.subtotal });
    if (!r.opciones.length) {
        const motivo = r.errores.map((e) => `${nombrePaqueteria(e.carrier)}: ${e.motivo}`).join(' · ');
        throw Object.assign(new Error(`Ninguna paquetería dio precio para este destino${motivo ? ` (${motivo})` : ''}`), { status: 400, publico: true });
    }
    res.json({
        opciones: r.opciones.map((o) => ({ ...o, paqueteria: nombrePaqueteria(o.carrier) })),
        sin_servicio: r.errores.map((e) => ({ paqueteria: nombrePaqueteria(e.carrier), motivo: e.motivo })),
    });
}));

// Una guía a la vez por pedido o devolución (doble clic o dos personas).
const generandoGuias = new Set();
const unaGuiaALaVez = (tipo, fn) => async (req, res, next) => {
    const k = `${tipo}${Number(req.params.id)}`;
    if (generandoGuias.has(k)) throw new Error('Ya se está generando esta guía; espera unos segundos');
    generandoGuias.add(k);
    try { await fn(req, res, next); } finally { generandoGuias.delete(k); }
};
// Destino con lo que capturó el cliente; de `extra` solo se toma lo que falte.
function completarDestino(destino, extra) {
    const d = { ...destino };
    for (const { campo } of envia.faltaDestino(destino)) if (extra && extra[campo]) d[campo] = String(extra[campo]).trim();
    return d;
}

app.post('/api/admin/pedidos/:id/envia/generar', rutaEnvio(unaGuiaALaVez('p', async (req, res) => {
    exigirEnvia();
    const p = await pedidoParaGuia(req.params.id);
    validarPedidoParaGuia(p);
    if (p.estado === 'enviado' && p.numero_guia) throw new Error('El pedido ya salió con guía; corrígela a mano si hace falta');
    if (await envioActivo(pool, p.id)) throw new Error('Este pedido ya tiene una guía generada; cancélala antes de generar otra');
    const cont = await contenidoPedido(p.id);
    const b = req.body || {};
    // La paquetería, el servicio y la dirección son los que eligió el cliente
    // al comprar: salen del pedido y del formulario solo se toma lo que falte.
    // Otro servicio o dirección solo lo usa un administrador y con motivo, y
    // queda en la bitácora con la diferencia de costo.
    const motivoCambio = String(b.motivo_cambio || '').trim().slice(0, 300);
    const otro = !!(b.carrier || b.servicio) && (String(b.carrier || '').toLowerCase() !== p.envio_carrier || String(b.servicio || '') !== String(p.envio_servicio || ''));
    const cambiaServicio = !!p.envio_carrier && otro;
    const cambiaAlgo = !!p.envio_carrier && (otro || !!motivoCambio);
    if (cambiaAlgo) {
        if (req.usuario.rol !== 'admin') throw new Error('El cliente eligió y pagó otro servicio de envío. Solo un administrador puede generar la guía con uno distinto.');
        if (motivoCambio.length < 10) throw new Error('Escribe por qué se cambia lo que eligió el cliente (mínimo 10 caracteres)');
    }
    const delCliente = !!p.envio_carrier && !cambiaAlgo;
    const carrier = delCliente ? p.envio_carrier : b.carrier || p.envio_carrier;
    const servicio = delCliente ? p.envio_servicio : b.servicio || p.envio_servicio;
    const destino = delCliente ? completarDestino(await destinoSugerido(p), b.destino) : b.destino;
    const cajas = (!delCliente && b.paquete ? [].concat(b.paquete) : await cajasDelPedido(p.id)) || [{ ...envia.CFG.paquete }];
    const g = await envia.generar({ destino, paquete: cajas, contenido: cont.texto, valor: p.subtotal, carrier, servicio, referencia: p.numero_orden, yaElegida: !cambiaServicio && !!p.envio_carrier });
    const transportista = nombrePaqueteria(g.carrier);
    // envio_servicio_nombre es "Paquetería · servicio": aquí solo el servicio.
    const servicioNombre = String((!cambiaServicio && p.envio_carrier && String(p.envio_servicio_nombre || '').split(' · ').slice(1).join(' · ')) || b.servicio_nombre || g.servicio).slice(0, 120);
    const datosEnvio = { pedidoId: p.id, g, servicioNombre, destino, cajas, usuarioId: req.usuario.id };
    // Sin página de la paquetería (sandbox): "Rastrear" abre el recorrido en Mis pedidos.
    const rastreoUrl = g.rastreo_url || rastreoPropio(p.id);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const pr = await client.query('SELECT * FROM pedidos WHERE id = $1 FOR UPDATE', [p.id]);
        const actual = pr.rows[0];
        if (!actual || ['cancelado', 'entregado'].includes(actual.estado)) throw new Error('El pedido cambió mientras se generaba la guía');
        await guardarEnvio(client, datosEnvio);
        await client.query('UPDATE pedidos SET numero_guia = $2, transportista = $3, rastreo_url = $4 WHERE id = $1', [p.id, g.guia, transportista, rastreoUrl]);
        const dif = cambiaServicio && g.precio != null && p.envio_costo_paqueteria != null ? redondear(g.precio - Number(p.envio_costo_paqueteria)) : null;
        await registrarProceso(client, p.id, 'envio', `Guía generada con ${transportista} (${servicioNombre}): ${g.guia}${g.precio != null ? ` · costo ${formatoMXN(g.precio)}` : ''}`
            + (cambiaServicio ? `. Servicio distinto al que eligió el cliente (${p.envio_servicio_nombre})${dif != null ? `; diferencia de costo ${dif >= 0 ? '+' : '−'}${formatoMXN(Math.abs(dif))}` : ''}. Motivo: ${motivoCambio}`
                : cambiaAlgo ? `. Se corrigieron los datos del envío. Motivo: ${motivoCambio}` : ''),
            { usuarioId: req.usuario.id, automatico: false });
        await auditar(client, req, { accion: cambiaServicio ? 'pedido_guia_otro_servicio' : 'pedido_guia_generada', entidad: 'pedido', entidad_id: p.numero_orden,
            antes: { guia: actual.numero_guia, transportista: actual.transportista, ...(cambiaServicio ? { servicio_cliente: p.envio_servicio_nombre, costo_cotizado: p.envio_costo_paqueteria } : {}) },
            despues: { guia: g.guia, transportista, servicio: servicioNombre, costo: g.precio, cajas: cajas.length }, motivo: cambiaAlgo ? motivoCambio : null });
        await client.query('COMMIT');
    } catch (e) {
        await client.query('ROLLBACK');
        await descartarGuia(datosEnvio);   // no dejar una guía huérfana en la paquetería
        throw e;
    } finally {
        client.release();
    }
    if (p.estado === 'enviado') avisarGuia(p.id, { corregida: false }).catch((e) => console.error('Aviso de guía:', e.message));
    res.json({
        message: `Guía ${g.guia} generada con ${transportista}`,
        numero_guia: g.guia, transportista, etiqueta_url: g.etiqueta_url, rastreo_url: rastreoUrl, costo: g.precio, guias: g.guias, cajas: cajas.length,
    });
})));

app.post('/api/admin/pedidos/:id/envia/cancelar', rutaEnvio(async (req, res) => {
    exigirEnvia();
    const p = await pedidoParaGuia(req.params.id);
    // Guía que no se canceló junto con su pedido: reintentar ahora o, si ya se
    // canceló directamente en Envia.com, cerrarla a mano (solo administrador).
    if (req.body && req.body.pendiente) {
        const pend = (await pool.query(`SELECT * FROM envios_paqueteria WHERE pedido_id = $1 AND cancelacion_pendiente AND NOT cancelada ORDER BY id DESC LIMIT 1`, [p.id])).rows[0];
        if (!pend) throw new Error('Este pedido ya no tiene guías por cancelar');
        if (req.body.ya_cancelada) {
            if (req.usuario.rol !== 'admin') throw new Error('Solo un administrador puede marcarla como cancelada');
            await pool.query('UPDATE envios_paqueteria SET cancelada = TRUE, cancelada_fecha = CURRENT_TIMESTAMP, cancelacion_pendiente = FALSE WHERE id = $1', [pend.id]);
            await registrarProceso(pool, p.id, 'envio', `Guía ${pend.guia} marcada como cancelada a mano en Envia.com`, { usuarioId: req.usuario.id, automatico: false });
            await auditar(pool, req, { accion: 'pedido_guia_cancelada', entidad: 'pedido', entidad_id: p.numero_orden, antes: { guia: pend.guia, transportista: nombrePaqueteria(pend.carrier) }, despues: { cancelada_en: 'Envia.com' } });
            return res.json({ message: `Guía ${pend.guia} marcada como cancelada` });
        }
        const c = await intentarCancelarGuia(pend);
        if (!c.ok) throw new Error(`La guía sigue sin cancelarse: ${c.motivo}`);
        return res.json({ message: `Guía ${pend.guia} cancelada en la paquetería` });
    }
    const e = await envioActivo(pool, p.id);
    if (!e) throw new Error('El pedido no tiene una guía generada con la paquetería');
    if (!['confirmado', 'procesando'].includes(p.estado)) throw new Error('La guía solo se cancela antes de que el pedido salga (confirmado o en preparación)');
    const r = { reembolso: null };
    for (const g of guiasDeEnvio(e)) { const c = await envia.cancelar(e.carrier, g); if (c.reembolso) r.reembolso = (r.reembolso || 0) + c.reembolso; }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('UPDATE envios_paqueteria SET cancelada = TRUE, cancelada_fecha = CURRENT_TIMESTAMP WHERE id = $1', [e.id]);
        await client.query('UPDATE pedidos SET numero_guia = NULL, transportista = NULL, rastreo_url = NULL WHERE id = $1 AND numero_guia = $2', [p.id, e.guia]);
        await registrarProceso(client, p.id, 'envio', `Guía ${e.guia} (${nombrePaqueteria(e.carrier)}) cancelada${r.reembolso ? `; se reembolsaron ${formatoMXN(r.reembolso)}` : ''}`,
            { usuarioId: req.usuario.id, automatico: false });
        await auditar(client, req, { accion: 'pedido_guia_cancelada', entidad: 'pedido', entidad_id: p.numero_orden, antes: { guia: e.guia, transportista: nombrePaqueteria(e.carrier) } });
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
    res.json({ message: `Guía ${e.guia} cancelada${r.reembolso ? ` (reembolso de ${formatoMXN(r.reembolso)})` : ''}` });
}));

// Guarda lo que respondió la paquetería y hace lo que toca:
//   entregado            → el pedido enviado pasa solo a "Entregado"
//   incidencia / regresa → avisa al cliente y al equipo (una vez por cambio)
// Con varias cajas el pedido se da por entregado hasta que llegan todas.
async function aplicarRastreo(e, mapa) {
    const guias = guiasDeEnvio(e);
    const ts = guias.map((g) => mapa[g]).filter(Boolean);
    if (!ts.length) { await pool.query('UPDATE envios_paqueteria SET consultado = CURRENT_TIMESTAMP WHERE id = $1', [e.id]); return e; }
    const clase = (t) => envia.claseEstado(t.estado);
    const entregadas = ts.filter((t) => clase(t) === 'entregado').length;
    const t = ts.find((x) => clase(x) === 'regresa') || ts.find((x) => clase(x) === 'incidencia')
        || (entregadas === guias.length ? ts[0] : ts.find((x) => clase(x) !== 'entregado'));
    const eventos = ts.length === 1 ? ts[0].eventos
        : ts.flatMap((x, i) => x.eventos.map((ev) => ({ ...ev, evento: `Caja ${i + 1}: ${ev.evento}` }))).sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
    const nueva = t ? clase(t) : 'camino';   // unas cajas ya llegaron y de otras aún no hay dato
    const u = (await pool.query(
        `UPDATE envios_paqueteria SET estado = COALESCE($2, estado), entrega_estimada = COALESCE($3, entrega_estimada), eventos = $4,
                rastreo_url = COALESCE($5, rastreo_url), clase_estado = COALESCE($6, clase_estado), consultado = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *`,
        [e.id, t ? t.estado : 'In transit', t ? t.entrega_estimada : null, JSON.stringify(eventos), ts[0].rastreo_url, nueva])).rows[0];
    // Solo quien hace el cambio da el aviso (dos consultas a la vez no lo repiten).
    const cambio = nueva && nueva !== e.aviso_clase
        && (await pool.query('UPDATE envios_paqueteria SET aviso_clase = $2 WHERE id = $1 AND aviso_clase IS DISTINCT FROM $2 RETURNING id', [e.id, nueva])).rows.length > 0;
    if (nueva === 'entregado') await marcarEntregadoPorPaqueteria(u, cambio);
    else if (cambio && ['incidencia', 'regresa'].includes(nueva)) await avisarIncidencia(u, nueva, t);
    return u;
}
async function marcarEntregadoPorPaqueteria(e, primeraVez) {
    if (e.devolucion_id) {
        if (!primeraVez) return;
        const d = (await pool.query('SELECT * FROM devoluciones WHERE id = $1', [e.devolucion_id])).rows[0];
        await registrarProceso(pool, e.pedido_id, 'envio', `El cambio de ${d.folio} se entregó, según ${nombrePaqueteria(e.carrier)} (guía ${e.guia})`);
        await avisarEnvioCliente(e, 'Tu cambio ya fue entregado', `${nombrePaqueteria(e.carrier)} reporta que entregó tu cambio ${d.folio}. Si no lo recibiste, escríbenos en Soporte.`);
        return;
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const p = (await client.query('SELECT * FROM pedidos WHERE id = $1 FOR UPDATE', [e.pedido_id])).rows[0];
        if (!p || p.numero_guia !== e.guia || !['confirmado', 'procesando', 'enviado'].includes(p.estado)) { await client.query('ROLLBACK'); return; }
        await client.query(`UPDATE pedidos SET estado = 'entregado', fecha_envio = COALESCE(fecha_envio, CURRENT_TIMESTAMP), fecha_entrega = CURRENT_TIMESTAMP WHERE id = $1`, [p.id]);
        await emitirGarantiasBase(client, p.id);
        await registrarProceso(client, p.id, 'estado', `Estado: ${p.estado} → entregado, según ${nombrePaqueteria(e.carrier)} (guía ${e.guia})`);
        await auditar(client, null, { accion: 'pedido_estado', entidad: 'pedido', entidad_id: p.numero_orden, antes: { estado: p.estado }, despues: { estado: 'entregado', guia: e.guia }, motivo: 'Entrega reportada por la paquetería' });
        await client.query('COMMIT');
        avisarPronto();
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; } finally { client.release(); }
}
async function avisarIncidencia(e, clase, t) {
    const paq = nombrePaqueteria(e.carrier);
    const ultimo = t && t.eventos && t.eventos[0];
    const detalle = ultimo ? ` Último movimiento: ${ultimo.evento}${ultimo.lugar ? ` (${ultimo.lugar})` : ''}.` : '';
    await registrarProceso(pool, e.pedido_id, 'envio', `${paq} reporta ${clase === 'regresa' ? 'que el paquete regresa al remitente' : 'un problema con la entrega'} (guía ${e.guia}).${detalle}`);
    await avisarEquipoEnvio(e.pedido_id, clase === 'regresa' ? 'Paquete de regreso' : 'Envío con incidencia', `${paq}, guía ${e.guia}.${detalle}`,
        e.devolucion_id ? `/admin/devoluciones.html?dev=${e.devolucion_id}` : null);
    await avisarEnvioCliente(e, clase === 'regresa' ? 'Tu paquete viene de regreso' : 'Hubo un problema con la entrega de tu paquete',
        `${paq} ${clase === 'regresa' ? 'no pudo entregarlo y lo regresa a Kozmok' : 'reportó un problema al entregarlo'}.${detalle} Ya lo estamos revisando; si quieres confirmar tu dirección o teléfono, escríbenos en Soporte.`);
}
// Aviso al cliente sobre su paquete: campana y, si quiere, correo.
async function avisarEnvioCliente(e, titulo, texto) {
    const c = (await pool.query(
        `SELECT pe.numero_orden, pe.estado, c.id, c.nombre, c.correo, c.token_baja, COALESCE((c.preferencias->>'estado_pedidos')::boolean, TRUE) AS quiere, (${CLIENTE_AVISABLE}) AS avisable
         FROM pedidos pe JOIN clientes c ON c.id = pe.cliente_id WHERE pe.id = $1`, [e.pedido_id])).rows[0];
    if (!c || (!e.devolucion_id && c.estado !== 'enviado')) return;   // antes de salir, el cliente todavía no ve la guía
    const url = e.devolucion_id ? `/devoluciones.html?dev=${e.devolucion_id}` : rastreoPropio(e.pedido_id);
    await notificarCliente(pool, c.id, { categoria: 'pedido', titulo, cuerpo: `${c.numero_orden} · ${texto}`, url });
    if (!c.avisable || !c.quiere) return;
    await enviarCorreo(pool, { para: c.correo, tipo: 'pedido', cliente_id: c.id, pedido_id: e.pedido_id, notificar: false,
        asunto: `${titulo} · ${c.numero_orden}`, cuerpo: `Hola ${c.nombre.split(' ')[0]}:\n\n${texto}\n\nPaquetería: ${nombrePaqueteria(e.carrier)}\nNúmero de guía: ${e.guia}`,
        boton: { texto: 'Ver el recorrido', url: urlBase(null) + url }, bajaUrl: bajaUrlDe(null, c.token_baja, 'estado_pedidos') });
}

// Rastreo automático: cada minuto revisa unas cuantas guías en camino, cada
// una como mucho cada RASTREO_AUTO_MIN minutos.
const RASTREO_AUTO_MIN = Math.max(RASTREO_MIN, Number(process.env.ENVIA_RASTREO_MIN) || 30);
async function rastrearEnvios() {
    if (!envia.configurado()) return;
    const r = await pool.query(
        `SELECT e.* FROM envios_paqueteria e JOIN pedidos p ON p.id = e.pedido_id
         WHERE NOT e.cancelada AND NOT e.cancelacion_pendiente AND e.modo = $1 AND COALESCE(e.clase_estado, '') NOT IN ('entregado', 'cancelada')
           AND (e.devolucion_id IS NOT NULL OR p.estado IN ('confirmado', 'procesando', 'enviado'))
           AND e.fecha > CURRENT_TIMESTAMP - INTERVAL '60 days'
           AND (e.consultado IS NULL OR e.consultado < CURRENT_TIMESTAMP - ($2 || ' minutes')::interval)
         ORDER BY e.consultado NULLS FIRST LIMIT 15`, [envia.CFG.modo, String(RASTREO_AUTO_MIN)]);
    if (!r.rows.length) return;
    let mapa;
    try { mapa = await envia.rastrear(r.rows.flatMap(guiasDeEnvio)); }
    catch (err) {
        // Sin respuesta: se vuelve a intentar en el siguiente turno, no cada minuto.
        await pool.query('UPDATE envios_paqueteria SET consultado = CURRENT_TIMESTAMP WHERE id = ANY($1)', [r.rows.map((e) => e.id)]);
        throw err;
    }
    for (const e of r.rows) await aplicarRastreo(e, mapa).catch((err) => console.error(`Rastreo ${e.guia}:`, err.message));
}

// Recorrido del paquete: lo guardado y, si ya pasó un rato, lo nuevo de la paquetería.
async function rastreoDeEnvio(e0, { forzar = false, ras = null } = {}) {
    let e = e0;
    const minutos = e.consultado ? (Date.now() - new Date(e.consultado).getTime()) / 60000 : Infinity;
    const terminado = ['entregado', 'cancelada'].includes(envia.claseEstado(e.estado));
    if (envia.configurado() && e.modo === envia.CFG.modo && !terminado && (minutos >= RASTREO_MIN || (forzar && minutos >= 0.5))) {
        try { e = await aplicarRastreo(e, await envia.rastrear(guiasDeEnvio(e))); }
        catch (err) { console.error(`Rastreo ${e.guia}:`, err.message); }
    }
    return {
        con_recorrido: true,
        paqueteria: nombrePaqueteria(e.carrier),
        servicio: e.servicio_nombre || e.servicio,
        guia: e.guia,
        rastreo_url: e.rastreo_url || (ras && ras.url) || null,
        estado: estadoEnvioTexto(e.estado),
        entrega_estimada: e.entrega_estimada,
        eventos: Array.isArray(e.eventos) ? e.eventos : [],
        actualizado: e.consultado,
    };
}
async function rastreoDePedido(p, { forzar = false } = {}) {
    const e = await envioActivo(pool, p.id);
    const ras = p.numero_guia ? Paqueterias.rastreo(p.transportista, p.numero_guia, p.rastreo_url) : null;
    if (!e) return { con_recorrido: false, paqueteria: ras && ras.nombre, guia: p.numero_guia, rastreo_url: ras && ras.url };
    return rastreoDeEnvio(e, { forzar, ras });
}

app.get('/api/admin/pedidos/:id/rastreo', rutaEnvio(async (req, res) => {
    const p = await pedidoParaGuia(req.params.id);
    res.json(await rastreoDePedido(p, { forzar: req.query.actualizar === '1' }));
}));

// Registrar el pago de un pedido SPEI / en tienda: lo marca como pagado,
// lo pasa a 'confirmado' y recién ahí otorga los puntos y actualiza métricas.
app.post('/api/admin/pedidos/:id/registrar-pago', asyncRoute(async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const pr = await client.query('SELECT * FROM pedidos WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (pr.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Pedido no encontrado' }); }
        const pedido = pr.rows[0];
        if (pedido.pago_estado === 'pagado') { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Este pedido ya está pagado' }); }
        if (pedido.estado === 'cancelado') { await client.query('ROLLBACK'); return res.status(400).json({ message: 'El pedido está cancelado' }); }
        // Comprobante: folio de la transferencia o del ticket de caja. Sin él
        // cualquiera podría "dar por pagado" un pedido que nadie pagó.
        const comprobante = String(req.body.comprobante || '').trim().slice(0, 60);
        if (comprobante.length < 4) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Escribe el folio o referencia del comprobante de pago (transferencia o ticket de caja)' }); }
        const repetido = await client.query('SELECT numero_orden FROM pedidos WHERE pago_comprobante = $1 AND id <> $2 LIMIT 1', [comprobante, pedido.id]);
        if (repetido.rows[0]) { await client.query('ROLLBACK'); return res.status(400).json({ message: `Ese comprobante ya se usó para el pedido ${repetido.rows[0].numero_orden}` }); }
        // Segregación de funciones: quien capturó la venta no confirma su pago.
        if (pedido.vendedor_id && Number(pedido.vendedor_id) === Number(req.usuario.id) && req.usuario.rol !== 'admin') {
            await client.query('ROLLBACK');
            return res.status(403).json({ message: 'Tú capturaste esta orden: otra persona del equipo debe confirmar su pago' });
        }

        await client.query(
            `UPDATE pedidos SET pago_estado = 'pagado',
                 estado = CASE WHEN estado = 'pendiente' THEN 'confirmado' ELSE estado END,
                 fecha_confirmacion = COALESCE(fecha_confirmacion, CURRENT_TIMESTAMP),
                 pago_comprobante = $2, pago_registrado_por = $3
             WHERE id = $1`,
            [req.params.id, comprobante, req.usuario.id]
        );
        await auditar(client, req, { accion: 'pago_registrado', entidad: 'pedido', entidad_id: pedido.numero_orden,
            antes: { pago_estado: pedido.pago_estado, estado: pedido.estado }, despues: { pago_estado: 'pagado', comprobante, total: pedido.total } });
        // Los pedidos con pago pendiente nacen en 'pendiente'; cuando salen de
        // ahí (aquí mismo o antes, moviéndolos en el pipeline) el trigger
        // trg_pedido_metricas ya suma la compra. Aquí solo se dan los puntos.
        const puntos_ganados = await aplicarCobroPedido(client, pedido, { metricas: false });
        await registrarProceso(client, pedido.id, 'pago',
            `Pago registrado (${pedido.metodo_pago || 'sin método'}); orden confirmada${puntos_ganados ? `, +${puntos_ganados} puntos al cliente` : ''}`,
            { usuarioId: req.usuario.id, automatico: false });
        await client.query('COMMIT');
        res.json({ message: 'Pago registrado. Pedido confirmado.', puntos_ganados });
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}));

// =========================================================
// ERP (Etapa 3): órdenes de clientes capturadas por el equipo
// Une los otros dos módulos: el cliente sale del CRM, los
// productos y el stock del SCM. Al confirmar una orden se
// valida y descuenta el stock, se registran los movimientos
// de inventario, se generan órdenes de compra si algo cae en
// stock crítico y queda guardada en el historial del cliente.
// =========================================================

// Capturar órdenes ERP requiere el permiso 'orden-nueva' (permisos.js):
// hoy lo tienen Administrador y Ventas.

const METODOS_ERP = {
    efectivo:      { texto: 'Efectivo en mostrador',  inmediato: true },
    tarjeta:       { texto: 'Tarjeta en mostrador',   inmediato: true },
    transferencia: { texto: 'Transferencia bancaria', inmediato: false },
};

// Ventas de los últimos N meses (incluido el actual), una fila por mes
// aunque no haya ventas, separadas por canal.
async function ventasPorMes(meses = 6) {
    const r = await pool.query(`
        SELECT TO_CHAR(m.mes, 'YYYY-MM') AS mes,
               COALESCE(SUM(p.total) FILTER (WHERE p.origen = 'en_linea'), 0) AS en_linea,
               COALESCE(SUM(p.total) FILTER (WHERE p.origen = 'erp'), 0)      AS erp,
               COUNT(p.id) AS ordenes
        FROM generate_series(DATE_TRUNC('month', CURRENT_DATE) - ($1::int - 1) * INTERVAL '1 month',
                             DATE_TRUNC('month', CURRENT_DATE), INTERVAL '1 month') AS m(mes)
        LEFT JOIN pedidos p ON DATE_TRUNC('month', p.fecha_pedido) = m.mes
                           AND p.estado <> 'cancelado' AND p.pago_estado = 'pagado'
        GROUP BY m.mes ORDER BY m.mes
    `, [meses]);
    return r.rows.map((x) => ({ mes: x.mes, en_linea: Number(x.en_linea), erp: Number(x.erp), ordenes: Number(x.ordenes) }));
}

async function masVendidosERP(limite = 5, desde = null, hasta = null) {
    const r = await pool.query(`
        SELECT pr.id, pr.nombre, SUM(pi.cantidad)::int AS unidades, SUM(pi.subtotal) AS importe
        FROM pedido_items pi
        JOIN pedidos p ON pi.pedido_id = p.id
        JOIN productos pr ON pi.producto_id = pr.id
        WHERE p.estado <> 'cancelado'
          AND ($2::date IS NULL OR p.fecha_pedido >= $2::date)
          AND ($3::date IS NULL OR p.fecha_pedido < $3::date + INTERVAL '1 day')
        GROUP BY pr.id ORDER BY unidades DESC, importe DESC LIMIT $1
    `, [limite, desde, hasta]);
    return r.rows;
}

app.get('/api/admin/erp/resumen', asyncRoute(async (req, res) => {
    const k = await pool.query(`
        SELECT
            (SELECT COUNT(*) FROM clientes WHERE estado_cliente = 'activo' AND etapa_crm IN ('Activo','Frecuente'))::int AS clientes_activos,
            (SELECT COUNT(*) FROM pedidos WHERE estado <> 'cancelado')::int AS ordenes_clientes,
            (SELECT COUNT(*) FROM pedidos WHERE estado <> 'cancelado' AND origen = 'erp')::int AS ordenes_erp,
            (SELECT COUNT(*) FROM pedidos WHERE estado <> 'cancelado' AND pago_estado = 'pendiente')::int AS pagos_pendientes,
            (SELECT COALESCE(SUM(total),0) FROM pedidos WHERE estado <> 'cancelado' AND pago_estado = 'pagado') AS ventas_totales,
            (SELECT COALESCE(SUM(pi.cantidad),0) FROM pedido_items pi JOIN pedidos p ON pi.pedido_id = p.id WHERE p.estado <> 'cancelado')::int AS productos_vendidos,
            (SELECT COUNT(*) FROM productos WHERE activo = true)::int AS productos_activos,
            (SELECT COUNT(*) FROM productos WHERE activo = true AND stock <= stock_minimo)::int AS stock_critico,
            (SELECT COUNT(*) FROM proveedores WHERE activo = true)::int AS proveedores,
            (SELECT COUNT(*) FROM ordenes_compra WHERE estado IN ('pendiente','en_proceso'))::int AS ordenes_compra_abiertas,
            (SELECT COUNT(*) FROM clientes)::int AS clientes_total,
            (SELECT COUNT(*) FROM interacciones)::int AS interacciones
    `);
    const ultimas = await pool.query(`
        SELECT p.id, p.numero_orden, p.fecha_pedido, p.total, p.estado, p.pago_estado, p.origen, COALESCE(c.nombre, 'Cliente eliminado') AS cliente_nombre
        FROM pedidos p LEFT JOIN clientes c ON p.cliente_id = c.id
        ORDER BY p.fecha_pedido DESC LIMIT 5
    `);
    const kp = k.rows[0];
    res.json({
        kpis: { ...kp, ventas_totales: Number(kp.ventas_totales) },
        ventas_por_mes: await ventasPorMes(6),
        mas_vendidos: await masVendidosERP(5),
        ultimas_ordenes: ultimas.rows,
    });
}));

// Listado de órdenes de clientes (de ambos canales) con búsqueda.
app.get('/api/admin/erp/ordenes', asyncRoute(async (req, res) => {
    const { busqueda, estado, origen } = req.query;
    const clienteId = Number(req.query.cliente_id) || null;
    const productoId = Number(req.query.producto_id) || null;
    const cond = [];
    const values = [];
    if (busqueda) { values.push(`%${busqueda}%`); cond.push(`(p.numero_orden ILIKE $${values.length} OR c.nombre ILIKE $${values.length} OR c.correo ILIKE $${values.length})`); }
    if (clienteId) { values.push(clienteId); cond.push(`p.cliente_id = $${values.length}`); }
    if (productoId) { values.push(productoId); cond.push(`EXISTS (SELECT 1 FROM pedido_items pi WHERE pi.pedido_id = p.id AND pi.producto_id = $${values.length})`); }
    if (estado && estado !== 'Todos') { values.push(estado); cond.push(`p.estado = $${values.length}`); }
    if (origen && origen !== 'Todos') { values.push(origen); cond.push(`p.origen = $${values.length}`); }
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const r = await pool.query(`
        SELECT p.id, p.numero_orden, p.fecha_pedido, p.subtotal, p.total, p.estado, p.pago_estado, p.metodo_pago, p.origen,
               c.id AS cliente_id, COALESCE(c.nombre, 'Cliente eliminado') AS cliente_nombre, c.correo AS cliente_correo, c.empresa AS cliente_empresa,
               u.nombre AS registrado_por,
               (SELECT COALESCE(SUM(cantidad),0)::int FROM pedido_items WHERE pedido_id = p.id) AS piezas
        FROM pedidos p
        LEFT JOIN clientes c ON p.cliente_id = c.id
        LEFT JOIN usuarios u ON p.vendedor_id = u.id
        ${where}
        ORDER BY p.fecha_pedido DESC
    `, values);
    res.json(r.rows);
}));

// Clientes del CRM para el paso 1 de "Nueva orden".
app.get('/api/admin/erp/clientes', asyncRoute(async (req, res) => {
    const q = (req.query.busqueda || '').trim();
    const soloId = Number(req.query.id) || null;
    const r = await pool.query(`
        SELECT c.id, c.nombre, c.correo, c.telefono, c.empresa, c.ciudad, c.etapa_crm, c.puntos,
               COALESCE(m.total_compras, 0) AS total_compras,
               (SELECT CONCAT_WS(', ', CONCAT_WS(' ', d.calle, d.numero), d.colonia, d.ciudad, d.estado) FROM direcciones d
                 WHERE d.cliente_id = c.id ORDER BY d.predeterminada DESC, d.id LIMIT 1) AS direccion
        FROM clientes c LEFT JOIN metricas_clientes m ON m.cliente_id = c.id
        WHERE c.estado_cliente = 'activo'
          AND ($1 = '' OR c.nombre ILIKE '%' || $1 || '%' OR c.correo ILIKE '%' || $1 || '%' OR c.empresa ILIKE '%' || $1 || '%')
          AND ($2::int IS NULL OR c.id = $2::int)
        ORDER BY c.nombre LIMIT 30
    `, [q, soloId]);
    res.json(r.rows);
}));

// Consulta de clientes desde el ERP (sin ir al CRM): listado con lo que
// cada uno le ha comprado a la empresa por los dos canales.
app.get('/api/admin/erp/clientes-consulta', asyncRoute(async (req, res) => {
    const q = (req.query.busqueda || '').trim();
    const etapa = ['Prospecto', 'Activo', 'Frecuente', 'Inactivo'].includes(req.query.etapa) ? req.query.etapa : null;
    const r = await pool.query(`
        SELECT c.id, c.nombre, c.correo, c.telefono, c.empresa, c.ciudad, c.etapa_crm, c.estado_cliente, c.puntos, c.fecha_registro,
               COUNT(p.id) FILTER (WHERE p.estado <> 'cancelado')::int AS ordenes,
               COUNT(p.id) FILTER (WHERE p.estado <> 'cancelado' AND p.origen = 'erp')::int AS ordenes_erp,
               COALESCE(SUM(p.total) FILTER (WHERE p.estado <> 'cancelado' AND p.pago_estado = 'pagado'), 0) AS total_cobrado,
               COALESCE(SUM(p.total) FILTER (WHERE p.estado <> 'cancelado' AND p.pago_estado = 'pendiente'), 0) AS por_cobrar,
               MAX(p.fecha_pedido) FILTER (WHERE p.estado <> 'cancelado') AS ultima_orden
        FROM clientes c LEFT JOIN pedidos p ON p.cliente_id = c.id
        WHERE ($1 = '' OR c.nombre ILIKE '%' || $1 || '%' OR c.correo ILIKE '%' || $1 || '%' OR c.empresa ILIKE '%' || $1 || '%')
          AND ($2::text IS NULL OR c.etapa_crm = $2)
        GROUP BY c.id
        ORDER BY total_cobrado DESC, c.nombre`, [q, etapa]);
    res.json(r.rows.map((x) => ({ ...x, total_cobrado: Number(x.total_cobrado), por_cobrar: Number(x.por_cobrar) })));
}));

// Ficha de un cliente para el ERP: datos del CRM, métricas y sus órdenes.
app.get('/api/admin/erp/clientes-consulta/:id', asyncRoute(async (req, res) => {
    const c = await pool.query(`
        SELECT c.id, c.nombre, c.correo, c.telefono, c.empresa, c.ciudad, c.estado, c.etapa_crm, c.estado_cliente,
               c.puntos, c.fecha_registro,
               COALESCE(m.total_compras, 0)::int AS total_compras, COALESCE(m.valor_total_compras, 0) AS valor_total,
               COALESCE(m.ticket_promedio, 0) AS ticket_promedio,
               (SELECT CONCAT_WS(', ', CONCAT_WS(' ', d.calle, d.numero), d.colonia, d.ciudad, d.estado) FROM direcciones d
                 WHERE d.cliente_id = c.id ORDER BY d.predeterminada DESC, d.id LIMIT 1) AS direccion,
               (SELECT MAX(i.fecha) FROM interacciones i WHERE i.cliente_id = c.id) AS ultima_interaccion
        FROM clientes c LEFT JOIN metricas_clientes m ON m.cliente_id = c.id
        WHERE c.id = $1`, [req.params.id]);
    if (c.rows.length === 0) return res.status(404).json({ message: 'Cliente no encontrado' });
    const ordenes = await pool.query(`
        SELECT p.id, p.numero_orden, p.fecha_pedido, p.total, p.estado, p.pago_estado, p.origen,
               (SELECT COALESCE(SUM(cantidad),0)::int FROM pedido_items WHERE pedido_id = p.id) AS piezas
        FROM pedidos p WHERE p.cliente_id = $1 ORDER BY p.fecha_pedido DESC`, [req.params.id]);
    const masComprados = await pool.query(`
        SELECT pr.nombre, SUM(pi.cantidad)::int AS unidades
        FROM pedido_items pi JOIN pedidos p ON p.id = pi.pedido_id JOIN productos pr ON pr.id = pi.producto_id
        WHERE p.cliente_id = $1 AND p.estado <> 'cancelado'
        GROUP BY pr.nombre ORDER BY unidades DESC LIMIT 5`, [req.params.id]);
    const x = c.rows[0];
    res.json({
        ...x, valor_total: Number(x.valor_total), ticket_promedio: Number(x.ticket_promedio),
        ordenes: ordenes.rows.map((o) => ({ ...o, total: Number(o.total) })),
        mas_comprados: masComprados.rows,
    });
}));

// Alta rápida de cliente desde el paso 1 (queda en el CRM como Prospecto
// y pasa a Activo al confirmarse su primera compra). La contraseña es
// temporal: el cliente la cambia en la tienda.
app.post('/api/admin/erp/clientes', requirePermiso('orden-nueva'), asyncRoute(async (req, res) => {
    const { nombre, telefono, empresa, ciudad } = req.body;
    const correo = seg.normalizarCorreo(req.body.correo);
    if (!nombre || !correo) return res.status(400).json({ message: 'Nombre y correo son obligatorios' });
    if (!seg.correoValido(correo)) return res.status(400).json({ message: 'El correo no es válido' });
    const existe = await pool.query('SELECT id FROM clientes WHERE LOWER(correo) = LOWER($1)', [correo]);
    if (existe.rows.length > 0) return res.status(400).json({ message: 'Ese correo ya está registrado en el CRM' });
    const dom = await correo_.dominioRecibeCorreo(correo);
    if (!dom.ok) return res.status(400).json({ message: dom.motivo + (dom.sugerencia ? ` ¿Quisiste decir ${dom.sugerencia}?` : '') });

    // Nadie del equipo conoce su contraseña: se le manda un enlace para crearla.
    const hash = await seg.hashPassword(crypto.randomBytes(24).toString('base64url') + 'Aa1#');
    let codigoSocio;
    for (let i = 0; i < 5; i++) {
        codigoSocio = generarCodigoSocio();
        const d = await pool.query('SELECT 1 FROM clientes WHERE codigo_socio = $1', [codigoSocio]);
        if (d.rows.length === 0) break;
    }
    const r = await pool.query(
        `INSERT INTO clientes (nombre, correo, password, telefono, empresa, ciudad, codigo_socio, estado_cliente, etapa_crm)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'activo','Prospecto')
         RETURNING id, nombre, correo, telefono, empresa, ciudad, etapa_crm, puntos`,
        [nombre, correo, hash, telefono || null, empresa || null, ciudad || null, codigoSocio]
    );
    await pool.query('INSERT INTO metricas_clientes (cliente_id) VALUES ($1) ON CONFLICT (cliente_id) DO NOTHING', [r.rows[0].id]);
    const invitado = await invitarClienteNuevo(req, { ...r.rows[0], correo });
    res.status(201).json({ cliente: { ...r.rows[0], total_compras: 0, direccion: null }, invitacion_enviada: invitado });
}));

// Productos del SCM para el paso 2 (solo activos; el stock es el real).
app.get('/api/admin/erp/productos', asyncRoute(async (req, res) => {
    const q = (req.query.busqueda || '').trim();
    const r = await pool.query(`
        SELECT p.id, p.nombre, p.marca, p.precio, p.stock, p.stock_minimo, p.imagen_url, p.proveedor_id, c.nombre AS categoria,
               (SELECT oc.folio || '|' || oc.fecha_estimada FROM ordenes_compra oc
                 WHERE oc.producto_id = p.id AND oc.estado IN ('pendiente','en_proceso') ORDER BY oc.id DESC LIMIT 1) AS reposicion_en_curso
        FROM productos p LEFT JOIN categorias c ON p.categoria_id = c.id
        WHERE p.activo = true
          AND ($1 = '' OR p.nombre ILIKE '%' || $1 || '%' OR p.marca ILIKE '%' || $1 || '%' OR c.nombre ILIKE '%' || $1 || '%')
        ORDER BY c.nombre, p.nombre
    `, [q]);
    res.json(r.rows);
}));

// Consulta de productos desde el ERP (sin ir al SCM): inventario con lo
// vendido de cada producto y su reposición en curso.
app.get('/api/admin/erp/productos-consulta', asyncRoute(async (req, res) => {
    const q = (req.query.busqueda || '').trim();
    const categoria = Number(req.query.categoria_id) || null;
    const r = await pool.query(`
        SELECT p.id, p.nombre, p.marca, p.precio, p.stock, p.stock_minimo, UPPER(p.restock) AS estrategia,
               p.categoria_id, c.nombre AS categoria, pr.nombre AS proveedor,
               CASE WHEN p.stock = 0 THEN 'agotado' WHEN p.stock <= p.stock_minimo THEN 'bajo' ELSE 'normal' END AS estado_stock,
               COALESCE((SELECT SUM(pi.cantidad) FROM pedido_items pi JOIN pedidos pe ON pe.id = pi.pedido_id
                          WHERE pi.producto_id = p.id AND pe.estado <> 'cancelado'), 0)::int AS vendidos,
               (SELECT COUNT(DISTINCT pi.pedido_id) FROM pedido_items pi JOIN pedidos pe ON pe.id = pi.pedido_id
                 WHERE pi.producto_id = p.id AND pe.estado <> 'cancelado')::int AS ordenes,
               (SELECT oc.folio FROM ordenes_compra oc WHERE oc.producto_id = p.id
                  AND oc.estado IN ('pendiente','en_proceso') ORDER BY oc.id DESC LIMIT 1) AS reposicion_en_curso
        FROM productos p
        LEFT JOIN categorias c ON c.id = p.categoria_id
        LEFT JOIN proveedores pr ON pr.id = p.proveedor_id
        WHERE p.activo = true
          AND ($1 = '' OR p.nombre ILIKE '%' || $1 || '%' OR p.marca ILIKE '%' || $1 || '%')
          AND ($2::int IS NULL OR p.categoria_id = $2::int)
        ORDER BY p.nombre`, [q, categoria]);
    res.json(r.rows.map((x) => ({ ...x, precio: Number(x.precio) })));
}));

// Ficha de un producto para el ERP: datos, inventario, órdenes de clientes
// que lo incluyen y sus últimos movimientos de inventario.
app.get('/api/admin/erp/productos-consulta/:id', asyncRoute(async (req, res) => {
    const p = await pool.query(`
        SELECT p.*, UPPER(p.restock) AS estrategia, c.nombre AS categoria, pr.nombre AS proveedor,
               pr.tiempo_entrega_dias,
               CASE WHEN p.stock = 0 THEN 'agotado' WHEN p.stock <= p.stock_minimo THEN 'bajo' ELSE 'normal' END AS estado_stock,
               (SELECT oc.folio || '|' || COALESCE(oc.fecha_estimada::text, '') FROM ordenes_compra oc WHERE oc.producto_id = p.id
                  AND oc.estado IN ('pendiente','en_proceso') ORDER BY oc.id DESC LIMIT 1) AS reposicion_en_curso
        FROM productos p
        LEFT JOIN categorias c ON c.id = p.categoria_id
        LEFT JOIN proveedores pr ON pr.id = p.proveedor_id
        WHERE p.id = $1`, [req.params.id]);
    if (p.rows.length === 0) return res.status(404).json({ message: 'Producto no encontrado' });
    const [ordenes, movimientos] = await Promise.all([
        pool.query(`
            SELECT pe.id, pe.numero_orden, pe.fecha_pedido, pe.estado, pe.origen, pi.cantidad, pi.precio_unitario,
                   COALESCE(c.nombre, 'Cliente eliminado') AS cliente_nombre
            FROM pedido_items pi JOIN pedidos pe ON pe.id = pi.pedido_id
            LEFT JOIN clientes c ON c.id = pe.cliente_id
            WHERE pi.producto_id = $1 ORDER BY pe.fecha_pedido DESC LIMIT 30`, [req.params.id]),
        pool.query(`
            SELECT COALESCE(m.fecha_movimiento, m.fecha) AS fecha, m.tipo, m.cantidad, m.motivo FROM movimientos_inventario m
            WHERE m.producto_id = $1 ORDER BY COALESCE(m.fecha_movimiento, m.fecha) DESC, m.id DESC LIMIT 8`, [req.params.id]),
    ]);
    const x = p.rows[0];
    const activas = ordenes.rows.filter((o) => o.estado !== 'cancelado');
    res.json({
        ...x, precio: Number(x.precio),
        vendidos: activas.reduce((s, o) => s + Number(o.cantidad), 0),
        ingresos: activas.reduce((s, o) => s + Number(o.cantidad) * Number(o.precio_unitario), 0),
        ordenes: ordenes.rows.map((o) => ({ ...o, precio_unitario: Number(o.precio_unitario) })),
        movimientos: movimientos.rows,
    });
}));

// Crear una orden de cliente (paso 3 → "Confirmar orden"). Todo en una
// transacción: si algo falla (p. ej. stock insuficiente) no se guarda nada.
// POST /erp/ordenes y POST /erp/ordenes/procesar (nombre del documento):
// Crear Orden → Reducir stock → Registrar movimiento → Guardar historial.
// Nueva orden del ERP (venta por teléfono o mostrador con envío).
app.post('/api/admin/erp/envios', requirePermiso('orden-nueva'), responderEnvios((req) => 'u' + req.usuario.id));

const procesarOrdenERP = asyncRoute(async (req, res) => {
    const { cliente_id, items, notas } = req.body;
    // Entrega: 'tienda' = se lo lleva en mostrador (sin envío); 'envio' = con
    // la paquetería cotizada en este paso (req.body.envio = { clave, opcion }).
    const enTienda = req.body.entrega === 'tienda';
    // Sin dirección no se pide guía al marcarla "enviada"; la entrega queda en envio_servicio_nombre.
    const direccion_envio = enTienda ? null : String(req.body.direccion_envio || '').trim().slice(0, 200);
    const metodo = METODOS_ERP[req.body.metodo] ? req.body.metodo : 'efectivo';
    const lineas = (Array.isArray(items) ? items : [])
        .map((i) => ({ producto_id: Number(i.producto_id), cantidad: Math.floor(Number(i.cantidad)) }))
        .filter((i) => i.producto_id && i.cantidad > 0);
    if (!cliente_id) return res.status(400).json({ message: 'Selecciona un cliente' });
    if (lineas.length === 0) return res.status(400).json({ message: 'Agrega al menos un producto' });

    const client = await pool.connect();
    const pasos = [];
    try {
        await client.query('BEGIN');
        const cli = await client.query(`SELECT id, nombre FROM clientes WHERE id = $1 AND estado_cliente = 'activo'`, [cliente_id]);
        if (cli.rows.length === 0) throw new Error('El cliente no existe o está inactivo');

        // 1) Validar stock (con bloqueo de fila para que dos órdenes no
        //    vendan la misma pieza).
        let subtotal = 0;
        const detalle = [];
        for (const l of lineas) {
            const pr = await client.query('SELECT id, nombre, precio, stock, activo, categoria_id FROM productos WHERE id = $1 FOR UPDATE', [l.producto_id]);
            if (pr.rows.length === 0 || !pr.rows[0].activo) throw new Error(`Producto ${l.producto_id} no disponible`);
            const p = pr.rows[0];
            if (p.stock < l.cantidad) throw new Error(`Stock insuficiente para "${p.nombre}" (disponible: ${p.stock})`);
            const lineaSub = Math.round(Number(p.precio) * l.cantidad * 100) / 100;
            subtotal += lineaSub;
            detalle.push({ ...l, nombre: p.nombre, precio: Number(p.precio), categoria_id: p.categoria_id, subtotal: lineaSub });
        }
        pasos.push({ clave: 'stock', texto: `Stock validado (${detalle.length} producto${detalle.length === 1 ? '' : 's'})` });

        // 2) Crear la orden.
        // Mismas promociones e impuestos que la tienda en línea (Etapa 4).
        const [promos, imps] = await Promise.all([promocionesVigentes(client), impuestosActivos(client)]);
        let opcionEnvio;
        if (enTienda) opcionEnvio = { precio: 0, minimo: 0, paqueteria: 'Recoge en tienda', descripcion: '', entrega: '' };
        else {
            if (!direccion_envio) throw new Error('Escribe la dirección de envío o marca que recoge en tienda');
            opcionEnvio = opcionEnvioGuardada(req.body.envio, 'u' + req.usuario.id, detalle) || undefined;
            if (!opcionEnvio && envia.configurado()) throw new Error('Cotiza y elige la paquetería del envío (las opciones vencen a los 60 minutos)');
            if (opcionEnvio && !direccion_envio.includes(opcionEnvio.cp)) throw new Error('La dirección cambió: vuelve a cotizar el envío para ese código postal');
            exigirDestinoCompleto(opcionEnvio, req.body.envio_contacto);
        }
        const cot = cotizarLineas(detalle, promos, imps, { opcionEnvio });
        subtotal = cot.subtotal;
        const impuestos = cot.impuestos_total;
        const envio = cot.envio;
        const total = cot.total;
        const m = METODOS_ERP[metodo];
        const folio = await client.query(`SELECT 'OR-' || LPAD(nextval('folio_erp_seq')::text, 3, '0') AS folio`);
        const numero_orden = folio.rows[0].folio;
        const ped = await client.query(
            `INSERT INTO pedidos (numero_orden, cliente_id, vendedor_id, origen, subtotal, impuestos, impuestos_detalle, envio, descuento,
                                  descuento_promocion, total, estado, metodo_pago, metodo_tipo, pago_estado, pago_referencia, pago_vence,
                                  direccion_envio, notas, fecha_confirmacion)
             VALUES ($1,$2,$3,'erp',$4,$5,$16,$6,0,$17,$7,$8,$9,$18,$10,$11,$12,$13,$14,$15) RETURNING *`,
            [numero_orden, cliente_id, req.usuario.id, subtotal, impuestos, envio, total,
                m.inmediato ? 'confirmado' : 'pendiente', m.texto, m.inmediato ? 'pagado' : 'pendiente',
                m.inmediato ? null : 'ERP-' + String(Math.floor(Math.random() * 1e10)).padStart(10, '0'),
                m.inmediato ? null : new Date(Date.now() + 3 * 86400000),
                direccion_envio || null, notas || null, m.inmediato ? new Date() : null,
                JSON.stringify(cot.impuestos), cot.descuento_promocion, metodo]
        );
        const pedido = ped.rows[0];
        if (enTienda) {
            await client.query(`UPDATE pedidos SET envio_servicio_nombre = 'Recoge en tienda' WHERE id = $1`, [pedido.id]);
            pedido.envio_servicio_nombre = 'Recoge en tienda';
        } else if (opcionEnvio && opcionEnvio.cp) {
            const u = await client.query(
                `UPDATE pedidos SET envio_carrier = $2, envio_servicio = $3, envio_servicio_nombre = $4, envio_entrega = $5, envio_sucursal = $6,
                        envio_costo_paqueteria = $7, envio_destino = $8 WHERE id = $1
                 RETURNING envio_carrier, envio_servicio, envio_servicio_nombre, envio_entrega, envio_sucursal`,
                [pedido.id, opcionEnvio.carrier, opcionEnvio.servicio, opcionEnvio.carrier ? `${opcionEnvio.paqueteria} · ${opcionEnvio.descripcion}` : opcionEnvio.paqueteria,
                    opcionEnvio.entrega || null, !!opcionEnvio.sucursal, opcionEnvio.carrier ? opcionEnvio.precio : null,
                    JSON.stringify(destinoParaGuia(opcionEnvio.destino, req.body.envio_contacto))]);
            Object.assign(pedido, u.rows[0]);
        }
        pasos.push({ clave: 'orden', texto: `Orden ${numero_orden} creada${enTienda ? ' (recoge en tienda, sin envío)' : pedido.envio_servicio_nombre ? ` · envío ${pedido.envio_servicio_nombre}` : ''}` });

        // 3) Partidas + descuento de stock + movimiento de inventario.
        for (const d of cot.lineas) {
            await client.query(
                `INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, promocion_id, descuento) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                [pedido.id, d.producto_id, d.cantidad, d.precio, d.subtotal, d.promocion_id, d.descuento]
            );
            await client.query('UPDATE productos SET stock = stock - $1 WHERE id = $2', [d.cantidad, d.producto_id]);
            await client.query(
                `INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, motivo, usuario_id) VALUES ($1,'salida',$2,$3,$4)`,
                [d.producto_id, d.cantidad, `Orden ERP ${numero_orden}`, req.usuario.id]
            );
        }
        pasos.push({ clave: 'inventario', texto: `Inventario actualizado y ${detalle.length} movimiento${detalle.length === 1 ? '' : 's'} registrado${detalle.length === 1 ? '' : 's'}` });

        // 4) Reabastecimiento automático (SCM) si algo quedó en stock crítico.
        const antesOC = await client.query(`SELECT COALESCE(MAX(id), 0) AS max FROM ordenes_compra`);
        for (const d of detalle) await generarOrdenAutomaticaSiCritico(client, d.producto_id, 'demanda');
        const nuevasOC = await client.query(`SELECT folio FROM ordenes_compra WHERE id > $1 ORDER BY id`, [antesOC.rows[0].max]);
        const foliosOC = nuevasOC.rows.map((r) => r.folio);
        if (foliosOC.length) pasos.push({ clave: 'reabasto', texto: `Orden de compra automática: ${foliosOC.join(', ')}` });

        // 5) Historial del cliente: si ya se cobró, puntos + métricas CRM
        //    (y pasa de Prospecto a Activo con su primera compra).
        let puntos_ganados = 0;
        if (m.inmediato) puntos_ganados = await aplicarCobroPedido(client, pedido);
        pasos.push({
            clave: 'historial',
            texto: m.inmediato
                ? `Historial del cliente actualizado${puntos_ganados ? ` (+${puntos_ganados} puntos)` : ''}`
                : 'Historial guardado; los puntos se acreditan al registrar el pago',
        });

        // Procesos internos: la bitácora de lo que el sistema hizo solo.
        const ORDEN_PASOS = ['orden', 'stock', 'inventario', 'reabasto', 'historial'];
        const bitacora = [...pasos].sort((x, y) => ORDEN_PASOS.indexOf(x.clave) - ORDEN_PASOS.indexOf(y.clave));
        for (const paso of bitacora) {
            await registrarProceso(client, pedido.id, paso.clave, paso.texto, { usuarioId: req.usuario.id });
        }

        await client.query('COMMIT');
        res.status(201).json({
            pedido: { ...pedido, cliente_nombre: cli.rows[0].nombre, items: detalle },
            pasos, puntos_ganados, ordenes_compra: foliosOC,
        });
    } catch (e) {
        await client.query('ROLLBACK');
        res.status(400).json({ message: seg.mensajeSeguro(e) });
    } finally {
        client.release();
    }
});
app.post('/api/admin/erp/ordenes', requirePermiso('orden-nueva'), procesarOrdenERP);
app.post('/api/admin/erp/ordenes/procesar', requirePermiso('orden-nueva'), procesarOrdenERP);

// Nivel de implementación del ERP. Como en el SCM, cada punto se
// calcula con datos reales: el nivel sube solo conforme se usa.
async function nivelERP() {
    const r = await pool.query(`
        SELECT
            (SELECT COUNT(DISTINCT c.id) FROM clientes c
              WHERE EXISTS (SELECT 1 FROM pedidos p WHERE p.cliente_id = c.id)
                 OR EXISTS (SELECT 1 FROM interacciones i WHERE i.cliente_id = c.id))::int AS clientes_crm,
            (SELECT COUNT(*) FROM productos WHERE activo = true AND proveedor_id IS NOT NULL)::int AS productos_scm,
            (SELECT COUNT(*) FROM pedidos WHERE origen = 'erp')::int AS ordenes_erp,
            (SELECT COUNT(*) FROM movimientos_inventario WHERE motivo LIKE 'Orden ERP %')::int AS movimientos_erp,
            (SELECT COUNT(*) FROM pedidos WHERE origen = 'erp' AND pago_estado = 'pagado' AND estado <> 'cancelado')::int AS ventas_erp,
            (SELECT COUNT(*) FROM pedidos WHERE origen = 'en_linea' AND pago_estado = 'pagado' AND estado <> 'cancelado')::int AS ventas_linea,
            (SELECT COUNT(*) FROM ordenes_compra WHERE notas LIKE 'Generada automáticamente%')::int AS oc_automaticas,
            (SELECT COUNT(*) FROM pedidos WHERE origen = 'erp' AND estado = 'entregado')::int AS erp_entregadas
    `);
    const d = r.rows[0];
    const checklist = [
        { clave: 'crm', etiqueta: 'Clientes integrados (CRM)', detalle: `${d.clientes_crm} clientes con compras o interacciones`, cumplido: d.clientes_crm > 0 },
        { clave: 'scm', etiqueta: 'Productos e inventario (SCM)', detalle: `${d.productos_scm} productos con proveedor asignado`, cumplido: d.productos_scm > 0 },
        { clave: 'ordenes', etiqueta: 'Órdenes de clientes funcionando (ERP)', detalle: `${d.ordenes_erp} órdenes capturadas en el ERP`, cumplido: d.ordenes_erp > 0 },
        { clave: 'movimientos', etiqueta: 'Movimientos de inventario automáticos', detalle: `${d.movimientos_erp} movimientos generados por órdenes ERP`, cumplido: d.movimientos_erp > 0 },
        { clave: 'reportes', etiqueta: 'Reportes empresariales completos', detalle: 'Ventas cobradas de los dos canales (tienda en línea y ERP)', cumplido: d.ventas_erp > 0 && d.ventas_linea > 0 },
        { clave: 'optimizado', etiqueta: 'Procesos optimizados', detalle: 'Reabasto automático en uso y órdenes ERP entregadas', cumplido: d.oc_automaticas > 0 && d.erp_entregadas > 0 },
    ];
    const cumplidos = checklist.filter((c) => c.cumplido).length;
    const nivelCalculado = cumplidos <= 2 ? 'basico' : cumplidos <= 4 ? 'integrado' : cumplidos === 5 ? 'automatizado' : 'optimizado';

    // EstadoERP (tabla estado_erp): en modo automático guarda el nivel
    // calculado; en modo manual manda el nivel que fijó el administrador.
    await pool.query(`INSERT INTO estado_erp (id, modo, nivel) VALUES (1, 'auto', $1) ON CONFLICT (id) DO NOTHING`, [nivelCalculado]);
    const e = await pool.query(`
        SELECT e.modo, e.nivel, e.nota, e.actualizado, u.nombre AS actualizado_por
        FROM estado_erp e LEFT JOIN usuarios u ON u.id = e.usuario_id WHERE e.id = 1`);
    let estado = e.rows[0];
    if (estado.modo === 'auto' && estado.nivel !== nivelCalculado) {
        const upd = await pool.query(
            `UPDATE estado_erp SET nivel = $1, actualizado = CURRENT_TIMESTAMP WHERE id = 1 RETURNING actualizado`, [nivelCalculado]);
        estado = { ...estado, nivel: nivelCalculado, actualizado: upd.rows[0].actualizado };
    }
    const nivel = estado.modo === 'manual' ? estado.nivel : nivelCalculado;
    return {
        nivel, nivel_calculado: nivelCalculado, modo: estado.modo,
        progreso: Math.round((NIVELES_ERP.indexOf(nivel) * 100) / (NIVELES_ERP.length - 1)),
        nota: estado.nota, actualizado: estado.actualizado, actualizado_por: estado.actualizado_por,
        checklist, cumplidos, total: checklist.length, datos: d,
    };
}
const NIVELES_ERP = ['basico', 'integrado', 'automatizado', 'optimizado'];

// GET /erp/estado (y /erp/nivel, que ya usaban las pantallas): nivel de
// implementación con su checklist.
app.get('/api/admin/erp/nivel', asyncRoute(async (req, res) => { res.json(await nivelERP()); }));
app.get('/api/admin/erp/estado', asyncRoute(async (req, res) => { res.json(await nivelERP()); }));

// PUT /erp/estado (solo admin): fijar el nivel a mano o regresar al
// cálculo automático.  Body: { modo: 'auto' }  o  { modo: 'manual', nivel, nota }
app.put('/api/admin/erp/estado', requireAdmin, asyncRoute(async (req, res) => {
    const modo = req.body.modo === 'manual' ? 'manual' : 'auto';
    const nivel = req.body.nivel;
    if (modo === 'manual' && !NIVELES_ERP.includes(nivel)) {
        return res.status(400).json({ message: 'Nivel no válido (basico, integrado, automatizado u optimizado)' });
    }
    await pool.query(`
        INSERT INTO estado_erp (id, modo, nivel, nota, usuario_id, actualizado)
        VALUES (1, $1, COALESCE($2, 'basico'), $3, $4, CURRENT_TIMESTAMP)
        ON CONFLICT (id) DO UPDATE SET modo = EXCLUDED.modo, nivel = COALESCE($2, estado_erp.nivel),
            nota = EXCLUDED.nota, usuario_id = EXCLUDED.usuario_id, actualizado = CURRENT_TIMESTAMP`,
        [modo, modo === 'manual' ? nivel : null, modo === 'manual' ? (req.body.nota || '').slice(0, 300) || null : null, req.usuario.id]);
    const r = await nivelERP();
    res.json({ message: modo === 'manual' ? `Nivel ERP fijado en "${r.nivel}"` : 'Nivel ERP en cálculo automático', ...r });
}));

// Lo que falta para el nivel Optimizado, para resolverlo desde el propio
// Nivel ERP sin ir al SCM: estado del reabasto automático, productos más
// cerca de su mínimo y órdenes ERP que aún no se entregan.
app.get('/api/admin/erp/optimizar', asyncRoute(async (req, res) => {
    const [cfg, auto, candidatos, porEntregar] = await Promise.all([
        leerConfigScm(pool),
        pool.query(`
            SELECT oc.folio, oc.estado, oc.cantidad, oc.fecha_creacion, p.nombre AS producto
            FROM ordenes_compra oc JOIN productos p ON p.id = oc.producto_id
            WHERE oc.notas LIKE 'Generada automáticamente%' ORDER BY oc.id DESC LIMIT 5`),
        pool.query(`
            SELECT p.id, p.nombre, p.stock, p.stock_minimo, p.restock, pr.nombre AS proveedor,
                   EXISTS (SELECT 1 FROM ordenes_compra oc WHERE oc.producto_id = p.id
                           AND oc.estado IN ('pendiente','en_proceso')) AS pedido_abierto
            FROM productos p LEFT JOIN proveedores pr ON pr.id = p.proveedor_id
            WHERE p.activo = true AND p.proveedor_id IS NOT NULL
            ORDER BY (p.stock - p.stock_minimo), p.nombre LIMIT 6`),
        pool.query(`
            SELECT p.id, p.numero_orden, p.estado, p.pago_estado, p.total, p.fecha_pedido, COALESCE(c.nombre, 'Cliente eliminado') AS cliente_nombre
            FROM pedidos p LEFT JOIN clientes c ON c.id = p.cliente_id
            WHERE p.origen = 'erp' AND p.estado NOT IN ('entregado','cancelado')
            ORDER BY p.fecha_pedido LIMIT 10`),
    ]);
    const entregadas = await pool.query(`SELECT COUNT(*)::int AS n FROM pedidos WHERE origen = 'erp' AND estado = 'entregado'`);
    const totalAuto = await pool.query(`SELECT COUNT(*)::int AS n FROM ordenes_compra WHERE notas LIKE 'Generada automáticamente%'`);
    res.json({
        config: cfg,
        reabasto: { automaticos: totalAuto.rows[0].n, recientes: auto.rows, candidatos: candidatos.rows },
        entregas: { entregadas: entregadas.rows[0].n, por_entregar: porEntregar.rows.map((o) => ({ ...o, total: Number(o.total) })) },
    });
}));

// GET /erp/metricas: los indicadores globales que pide el documento
// (ventas totales, órdenes procesadas, productos vendidos, clientes
// activos e inventario disponible) en una sola respuesta.
app.get('/api/admin/erp/metricas', asyncRoute(async (req, res) => { res.json(await metricasERP()); }));

async function metricasERP() {
    const r = await pool.query(`
        SELECT
            (SELECT COALESCE(SUM(total),0) FROM pedidos WHERE estado <> 'cancelado' AND pago_estado = 'pagado') AS ventas_totales,
            (SELECT COUNT(*) FROM pedidos WHERE estado <> 'cancelado' AND pago_estado = 'pagado')::int AS ordenes_procesadas,
            (SELECT COUNT(*) FROM pedidos WHERE estado <> 'cancelado' AND pago_estado = 'pagado' AND origen = 'erp')::int AS ordenes_procesadas_erp,
            (SELECT COUNT(*) FROM pedidos WHERE estado <> 'cancelado' AND pago_estado = 'pendiente')::int AS ordenes_por_cobrar,
            (SELECT COALESCE(SUM(pi.cantidad),0) FROM pedido_items pi JOIN pedidos p ON p.id = pi.pedido_id
              WHERE p.estado <> 'cancelado')::int AS productos_vendidos,
            (SELECT COUNT(*) FROM clientes WHERE estado_cliente = 'activo' AND etapa_crm IN ('Activo','Frecuente'))::int AS clientes_activos,
            (SELECT COALESCE(SUM(stock),0) FROM productos WHERE activo = true)::int AS inventario_unidades,
            (SELECT COALESCE(SUM(stock * precio),0) FROM productos WHERE activo = true) AS inventario_valor,
            (SELECT COUNT(*) FROM productos WHERE activo = true AND stock > 0)::int AS productos_con_stock,
            (SELECT COUNT(*) FROM productos WHERE activo = true AND stock <= stock_minimo)::int AS productos_criticos
    `);
    const m = r.rows[0];
    return ({
        ventas_totales: Number(m.ventas_totales),
        ordenes_procesadas: m.ordenes_procesadas,
        ordenes_procesadas_erp: m.ordenes_procesadas_erp,
        ordenes_por_cobrar: m.ordenes_por_cobrar,
        productos_vendidos: m.productos_vendidos,
        clientes_activos: m.clientes_activos,
        inventario_disponible: {
            unidades: m.inventario_unidades, valor: Number(m.inventario_valor),
            productos_con_stock: m.productos_con_stock, productos_criticos: m.productos_criticos,
        },
    });
}

// Reportes ERP (dashboard empresarial) con rango de fechas opcional.
const fechaISO = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
app.get('/api/admin/erp/reportes', asyncRoute(async (req, res) => {
    const d = fechaISO(req.query.desde), h = fechaISO(req.query.hasta);
    res.json(await enCache(`erp:${d}:${h}`, () => reporteERP(d, h), 15000));
}));

// Envíos de los pedidos del periodo: lo que pagaron los clientes contra lo que
// cobró la paquetería a Kozmok. La diferencia solo compara pedidos con guía
// generada (su costo se conoce); las capturadas a mano y los que aún no la
// tienen se cuentan aparte. Las guías canceladas no suman.
async function reporteEnvios(desde, hasta) {
    const r = await pool.query(`
        WITH ped AS (
            SELECT p.id, p.envio FROM pedidos p
            WHERE p.estado <> 'cancelado' AND p.pago_estado = 'pagado' AND p.direccion_envio IS NOT NULL
              AND ($1::date IS NULL OR p.fecha_pedido >= $1::date) AND ($2::date IS NULL OR p.fecha_pedido < $2::date + INTERVAL '1 day')
        ), guias AS (
            SELECT e.pedido_id, e.devolucion_id, e.carrier, e.costo, ped.envio FROM envios_paqueteria e JOIN ped ON ped.id = e.pedido_id
            WHERE NOT e.cancelada AND NOT e.cancelacion_pendiente AND e.costo IS NOT NULL AND e.modo = $3
        )
        SELECT (SELECT COALESCE(SUM(envio), 0) FROM guias WHERE devolucion_id IS NULL) AS cobrado,
               (SELECT COUNT(*)::int FROM guias WHERE devolucion_id IS NULL) AS pedidos,
               (SELECT COALESCE(SUM(costo), 0) FROM guias WHERE devolucion_id IS NULL) AS guias,
               (SELECT COUNT(*)::int FROM guias WHERE devolucion_id IS NOT NULL) AS cambios,
               (SELECT COALESCE(SUM(costo), 0) FROM guias WHERE devolucion_id IS NOT NULL) AS guias_cambios,
               (SELECT COUNT(*)::int FROM guias WHERE devolucion_id IS NULL AND envio = 0) AS gratis,
               (SELECT COALESCE(SUM(costo), 0) FROM guias WHERE devolucion_id IS NULL AND envio = 0) AS guias_gratis,
               (SELECT COALESCE(SUM(g.envio), 0) FROM guias g WHERE g.devolucion_id IS NULL AND EXISTS
                    (SELECT 1 FROM devoluciones d WHERE d.pedido_id = g.pedido_id AND d.estado = 'reembolsada' AND d.incluye_envio)) AS reembolsado,
               (SELECT COUNT(*)::int FROM ped WHERE NOT EXISTS (SELECT 1 FROM guias g WHERE g.pedido_id = ped.id AND g.devolucion_id IS NULL)) AS sin_costo,
               (SELECT COALESCE(SUM(envio), 0) FROM ped WHERE NOT EXISTS (SELECT 1 FROM guias g WHERE g.pedido_id = ped.id AND g.devolucion_id IS NULL)) AS sin_costo_cobrado,
               (SELECT COALESCE(json_agg(x ORDER BY x.costo DESC), '[]') FROM
                    (SELECT carrier, COUNT(*)::int AS guias, SUM(costo)::float AS costo FROM guias GROUP BY carrier) x) AS por_paqueteria`, [desde, hasta, envia.CFG.modo]);
    const e = r.rows[0];
    for (const k of ['cobrado', 'guias', 'guias_cambios', 'guias_gratis', 'reembolsado', 'sin_costo_cobrado']) e[k] = redondear(e[k]);
    e.diferencia = redondear(e.cobrado - e.reembolsado - e.guias - e.guias_cambios);
    e.por_paqueteria = e.por_paqueteria.map((x) => ({ ...x, paqueteria: nombrePaqueteria(x.carrier), costo: redondear(x.costo) }));
    return e;
}

async function reporteERP(desde, hasta) {
    const rango = `($1::date IS NULL OR p.fecha_pedido >= $1::date) AND ($2::date IS NULL OR p.fecha_pedido < $2::date + INTERVAL '1 day')`;

    const q_k = pool.query(`
        SELECT
            COALESCE(SUM(p.total) FILTER (WHERE p.pago_estado = 'pagado'), 0) AS ventas_totales,
            COUNT(*)::int AS ordenes,
            COUNT(*) FILTER (WHERE p.origen = 'erp')::int AS ordenes_erp,
            COUNT(*) FILTER (WHERE p.origen = 'en_linea')::int AS ordenes_en_linea,
            COUNT(*) FILTER (WHERE p.pago_estado = 'pendiente')::int AS pagos_pendientes,
            COALESCE(SUM(p.total) FILTER (WHERE p.pago_estado = 'pendiente'), 0) AS por_cobrar,
            COUNT(DISTINCT p.cliente_id)::int AS clientes_con_compra,
            COALESCE(AVG(p.total) FILTER (WHERE p.pago_estado = 'pagado'), 0) AS ticket_promedio
        FROM pedidos p WHERE p.estado <> 'cancelado' AND ${rango}
    `, [desde, hasta]);
    const q_piezas = pool.query(`
        SELECT COALESCE(SUM(pi.cantidad),0)::int AS n FROM pedido_items pi JOIN pedidos p ON pi.pedido_id = p.id
        WHERE p.estado <> 'cancelado' AND ${rango}
    `, [desde, hasta]);
    const q_activos = pool.query(`SELECT COUNT(*)::int AS n FROM clientes WHERE estado_cliente = 'activo' AND etapa_crm IN ('Activo','Frecuente')`);
    const q_porEstado = pool.query(`
        SELECT p.estado, COUNT(*)::int AS total FROM pedidos p WHERE ${rango} GROUP BY p.estado
    `, [desde, hasta]);

    // Inventario disponible por rotación (unidades vendidas en 90 días
    // contra el stock actual de cada producto).
    const q_inv = pool.query(`
        SELECT p.id, p.nombre, p.stock, p.precio,
               COALESCE((SELECT SUM(pi.cantidad) FROM pedido_items pi JOIN pedidos pe ON pi.pedido_id = pe.id
                          WHERE pi.producto_id = p.id AND pe.estado <> 'cancelado'
                            AND pe.fecha_pedido >= CURRENT_DATE - INTERVAL '90 days'), 0)::int AS vendidas_90
        FROM productos p WHERE p.activo = true
    `);
    const [k, piezas, activos, porEstado, inv] = await Promise.all([q_k, q_piezas, q_activos, q_porEstado, q_inv]);
    const rot = { alta: { productos: 0, unidades: 0, valor: 0 }, media: { productos: 0, unidades: 0, valor: 0 }, baja: { productos: 0, unidades: 0, valor: 0 } };
    inv.rows.forEach((p) => {
        const indice = p.stock + p.vendidas_90 > 0 ? p.vendidas_90 / (p.stock + p.vendidas_90) : 0;
        const g = indice >= 0.15 ? 'alta' : indice > 0 ? 'media' : 'baja';
        rot[g].productos++; rot[g].unidades += p.stock; rot[g].valor += p.stock * Number(p.precio);
    });

    const kp = k.rows[0];
    return ({
        rango: { desde, hasta },
        kpis: {
            ventas_totales: Number(kp.ventas_totales), ordenes: kp.ordenes, ordenes_erp: kp.ordenes_erp,
            ordenes_en_linea: kp.ordenes_en_linea, pagos_pendientes: kp.pagos_pendientes, por_cobrar: Number(kp.por_cobrar),
            clientes_con_compra: kp.clientes_con_compra, ticket_promedio: Math.round(Number(kp.ticket_promedio) * 100) / 100,
            productos_vendidos: piezas.rows[0].n, clientes_activos: activos.rows[0].n,
        },
        ventas_por_mes: await ventasPorMes(6),
        mas_vendidos: await masVendidosERP(6, desde, hasta),
        ordenes_por_estado: porEstado.rows,
        inventario_rotacion: rot,
        envios: await reporteEnvios(desde, hasta),
        nivel: await nivelERP(),
    });
}

// Reportes ERP guardados (tabla reportes_erp): una foto de los
// indicadores del periodo para consultarla después.
app.get('/api/admin/erp/reportes/guardados', asyncRoute(async (req, res) => {
    const r = await pool.query(`
        SELECT r.id, r.nombre, r.desde, r.hasta, r.fecha, u.nombre AS usuario_nombre,
               (r.datos->'kpis'->>'ventas_totales')::numeric AS ventas_totales,
               (r.datos->'kpis'->>'ordenes')::int AS ordenes
        FROM reportes_erp r LEFT JOIN usuarios u ON u.id = r.usuario_id
        ORDER BY r.fecha DESC LIMIT 50`);
    res.json(r.rows.map((x) => ({ ...x, ventas_totales: Number(x.ventas_totales) })));
}));

app.get('/api/admin/erp/reportes/guardados/:id', asyncRoute(async (req, res) => {
    const r = await pool.query(`
        SELECT r.*, u.nombre AS usuario_nombre FROM reportes_erp r LEFT JOIN usuarios u ON u.id = r.usuario_id
        WHERE r.id = $1`, [req.params.id]);
    if (r.rows.length === 0) return res.status(404).json({ message: 'Reporte no encontrado' });
    res.json(r.rows[0]);
}));

app.post('/api/admin/erp/reportes/guardados', asyncRoute(async (req, res) => {
    const desde = fechaISO(req.body.desde);
    const hasta = fechaISO(req.body.hasta);
    const rango = desde || hasta ? `${desde || 'inicio'} a ${hasta || 'hoy'}` : 'todo el histórico';
    const nombre = String(req.body.nombre || '').trim().slice(0, 120) || `Reporte ERP (${rango})`;
    // La foto incluye también el inventario disponible de ese momento.
    const datos = { ...(await reporteERP(desde, hasta)), inventario_disponible: (await metricasERP()).inventario_disponible };
    const r = await pool.query(
        `INSERT INTO reportes_erp (nombre, desde, hasta, datos, usuario_id) VALUES ($1,$2,$3,$4,$5) RETURNING id, nombre, fecha`,
        [nombre, desde, hasta, JSON.stringify(datos), req.usuario.id]);
    res.status(201).json({ message: 'Reporte guardado', reporte: r.rows[0] });
}));

app.delete('/api/admin/erp/reportes/guardados/:id', asyncRoute(async (req, res) => {
    const r = await pool.query('DELETE FROM reportes_erp WHERE id = $1 RETURNING id', [req.params.id]);
    if (r.rows.length === 0) return res.status(404).json({ message: 'Reporte no encontrado' });
    res.json({ message: 'Reporte eliminado' });
}));

// ---------------------------------------------------------
// RECURSOS (ERP): una sola vista de los recursos de la empresa.
//   - Humanos     -> usuarios internos por rol (tabla usuarios)
//   - Materiales  -> inventario del SCM (tabla productos)
//   - Financieros -> ventas cobradas, por cobrar y reposición comprometida
//   - Registrados -> equipo, vehículos, instalaciones y presupuestos
//                    (tabla recursos_erp, lo único que no existía)
// ---------------------------------------------------------
const TIPOS_RECURSO = ['equipo', 'vehiculo', 'instalacion', 'presupuesto'];
const AREAS_RECURSO = ['administracion', 'ventas', 'logistica'];
const ESTADOS_RECURSO = ['disponible', 'en_uso', 'mantenimiento', 'baja'];

app.get('/api/admin/erp/recursos', asyncRoute(async (req, res) => {
    const [humanos, materiales, financieros, registrados] = await Promise.all([
        pool.query(`
            SELECT rol, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE activo)::int AS activos
            FROM usuarios GROUP BY rol`),
        pool.query(`
            SELECT COUNT(*)::int AS productos,
                   COALESCE(SUM(stock),0)::int AS unidades,
                   COALESCE(SUM(stock * COALESCE(NULLIF(costo_unitario,0), precio)),0) AS valor_costo,
                   COALESCE(SUM(stock * precio),0) AS valor_venta,
                   COUNT(*) FILTER (WHERE stock <= stock_minimo)::int AS criticos
            FROM productos WHERE activo = true`),
        pool.query(`
            SELECT
              (SELECT COALESCE(SUM(total),0) FROM pedidos WHERE estado <> 'cancelado' AND pago_estado = 'pagado') AS ingresos,
              (SELECT COALESCE(SUM(total),0) FROM pedidos WHERE estado <> 'cancelado' AND pago_estado = 'pendiente') AS por_cobrar,
              (SELECT COALESCE(SUM(oc.cantidad * COALESCE(NULLIF(pr.costo_unitario,0), pr.precio)),0)
                 FROM ordenes_compra oc JOIN productos pr ON pr.id = oc.producto_id
                WHERE oc.estado IN ('pendiente','en_proceso')) AS reposicion_comprometida`),
        pool.query(`
            SELECT r.*, u.nombre AS responsable_nombre, u.rol AS responsable_rol
            FROM recursos_erp r LEFT JOIN usuarios u ON u.id = r.responsable_id
            ORDER BY r.tipo, r.nombre`),
    ]);
    const m = materiales.rows[0];
    const f = financieros.rows[0];
    const presupuestos = registrados.rows.filter((r) => r.tipo === 'presupuesto' && r.estado !== 'baja');
    res.json({
        humanos: Object.keys(ROLES_INTERNOS).map((rol) => {
            const h = humanos.rows.find((x) => x.rol === rol) || { total: 0, activos: 0 };
            return { rol, nombre: ROLES_INTERNOS[rol].nombre, total: h.total, activos: h.activos };
        }),
        materiales: {
            productos: m.productos, unidades: m.unidades, criticos: m.criticos,
            valor_costo: Number(m.valor_costo), valor_venta: Number(m.valor_venta),
        },
        financieros: {
            ingresos: Number(f.ingresos), por_cobrar: Number(f.por_cobrar),
            reposicion_comprometida: Number(f.reposicion_comprometida),
            presupuesto_asignado: presupuestos.reduce((a, r) => a + Number(r.valor) * r.cantidad, 0),
        },
        registrados: registrados.rows.map((r) => ({ ...r, valor: Number(r.valor) })),
    });
}));

function validarRecurso(b) {
    const nombre = String(b.nombre || '').trim().slice(0, 120);
    if (!nombre) return { error: 'El nombre es obligatorio' };
    if (!TIPOS_RECURSO.includes(b.tipo)) return { error: 'Tipo no válido (equipo, vehiculo, instalacion o presupuesto)' };
    const area = AREAS_RECURSO.includes(b.area) ? b.area : 'administracion';
    const estado = ESTADOS_RECURSO.includes(b.estado) ? b.estado : 'disponible';
    const cantidad = b.cantidad === undefined || b.cantidad === '' ? 1 : Number(b.cantidad);
    const valor = b.valor === undefined || b.valor === '' ? 0 : Number(b.valor);
    if (!Number.isInteger(cantidad) || cantidad < 0) return { error: 'La cantidad debe ser un entero de 0 o más' };
    if (!Number.isFinite(valor) || valor < 0) return { error: 'El valor debe ser 0 o más' };
    const responsable_id = b.responsable_id ? Number(b.responsable_id) : null;
    return { datos: [nombre, b.tipo, area, String(b.descripcion || '').trim().slice(0, 300) || null, cantidad, valor, estado, responsable_id] };
}

app.post('/api/admin/erp/recursos', asyncRoute(async (req, res) => {
    const v = validarRecurso(req.body);
    if (v.error) return res.status(400).json({ message: v.error });
    const r = await pool.query(`
        INSERT INTO recursos_erp (nombre, tipo, area, descripcion, cantidad, valor, estado, responsable_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, v.datos);
    res.status(201).json({ message: 'Recurso registrado', recurso: r.rows[0] });
}));

app.put('/api/admin/erp/recursos/:id', asyncRoute(async (req, res) => {
    const v = validarRecurso(req.body);
    if (v.error) return res.status(400).json({ message: v.error });
    const r = await pool.query(`
        UPDATE recursos_erp SET nombre=$1, tipo=$2, area=$3, descripcion=$4, cantidad=$5, valor=$6, estado=$7, responsable_id=$8
        WHERE id = $9 RETURNING *`, [...v.datos, req.params.id]);
    if (r.rows.length === 0) return res.status(404).json({ message: 'Recurso no encontrado' });
    res.json({ message: 'Recurso actualizado', recurso: r.rows[0] });
}));

app.delete('/api/admin/erp/recursos/:id', asyncRoute(async (req, res) => {
    const r = await pool.query('DELETE FROM recursos_erp WHERE id = $1 RETURNING id', [req.params.id]);
    if (r.rows.length === 0) return res.status(404).json({ message: 'Recurso no encontrado' });
    res.json({ message: 'Recurso eliminado' });
}));

// =========================================================
// ADMIN: SEGURIDAD (Etapa 5) — tablero de ataques y defensas
// =========================================================
app.get('/api/admin/seguridad/resumen', requireAdmin, asyncRoute(async (req, res) => {
    const [k, porTipo, eventos, intentos, bloqueos, sesiones, topIps] = await Promise.all([
        pool.query(`
            SELECT (SELECT COUNT(*)::int FROM intentos_login WHERE NOT exito AND fecha > CURRENT_TIMESTAMP - INTERVAL '24 hours') AS fallidos_24h,
                   (SELECT COUNT(*)::int FROM intentos_login WHERE exito AND fecha > CURRENT_TIMESTAMP - INTERVAL '24 hours') AS exitosos_24h,
                   (SELECT COUNT(*)::int FROM bloqueos WHERE levantado IS NULL AND hasta > CURRENT_TIMESTAMP) AS bloqueos_activos,
                   (SELECT COUNT(*)::int FROM eventos_seguridad WHERE tipo = 'inyeccion_sql' AND fecha > CURRENT_TIMESTAMP - INTERVAL '7 days') AS sqli_7d,
                   (SELECT COUNT(*)::int FROM eventos_seguridad WHERE tipo = 'xss' AND fecha > CURRENT_TIMESTAMP - INTERVAL '7 days') AS xss_7d,
                   (SELECT COUNT(*)::int FROM eventos_seguridad WHERE tipo IN ('sesion_robada','token_invalido','sesion_revocada') AND severidad <> 'info' AND fecha > CURRENT_TIMESTAMP - INTERVAL '7 days') AS sesiones_7d,
                   (SELECT COUNT(*)::int FROM sesiones WHERE revocada IS NULL AND expira > CURRENT_TIMESTAMP) AS sesiones_activas`),
        pool.query(`SELECT tipo, COUNT(*)::int AS total FROM eventos_seguridad WHERE fecha > CURRENT_TIMESTAMP - INTERVAL '7 days' GROUP BY tipo ORDER BY total DESC`),
        pool.query(`
            SELECT e.*, c.nombre AS cliente_nombre, u.nombre AS usuario_nombre FROM eventos_seguridad e
            LEFT JOIN clientes c ON c.id = e.cliente_id LEFT JOIN usuarios u ON u.id = e.usuario_id
            ORDER BY e.fecha DESC LIMIT 300`),
        pool.query(`SELECT * FROM intentos_login ORDER BY fecha DESC LIMIT 150`),
        pool.query(`
            SELECT b.*, (b.levantado IS NULL AND b.hasta > CURRENT_TIMESTAMP) AS activo, u.nombre AS levantado_por_nombre
            FROM bloqueos b LEFT JOIN usuarios u ON u.id = b.levantado_por ORDER BY b.creado DESC LIMIT 60`),
        pool.query(`
            SELECT s.id, s.tipo, s.ip, s.user_agent, s.creada, s.ultimo_uso, s.expira,
                   COALESCE(c.nombre, u.nombre) AS dueno, COALESCE(c.correo, u.email) AS correo
            FROM sesiones s LEFT JOIN clientes c ON c.id = s.cliente_id LEFT JOIN usuarios u ON u.id = s.usuario_id
            WHERE s.revocada IS NULL AND s.expira > CURRENT_TIMESTAMP ORDER BY s.ultimo_uso DESC LIMIT 100`),
        pool.query(`
            SELECT ip, COUNT(*)::int AS fallos, COUNT(DISTINCT correo)::int AS cuentas, MAX(fecha) AS ultimo
            FROM intentos_login WHERE NOT exito AND fecha > CURRENT_TIMESTAMP - INTERVAL '24 hours'
            GROUP BY ip ORDER BY fallos DESC LIMIT 10`),
    ]);
    const C = seg.CONFIG;
    res.json({
        kpis: k.rows[0], eventos_por_tipo: porTipo.rows, eventos: eventos.rows, intentos: intentos.rows,
        bloqueos: bloqueos.rows, sesiones: sesiones.rows.map((x) => ({ ...x, actual: req.sesion && x.id === req.sesion.id })), top_ips: topIps.rows,
        config: {
            max_fallos_cuenta: C.maxFallosCuenta, max_fallos_ip: C.maxFallosIp, ventana_min: C.ventanaMin,
            bloqueo_cuenta_min: C.bloqueoCuentaMin, bloqueo_ip_min: C.bloqueoIpMin, horas_sesion_cliente: C.horasSesionCliente,
            horas_sesion_equipo: C.horasSesionEquipo, inactividad_min_equipo: C.minInactividadEquipo, filtro_sql: C.filtroSQL, costo_bcrypt: C.costoBcrypt,
        },
    });
}));
app.post('/api/admin/seguridad/bloqueos/:id/levantar', requireAdmin, asyncRoute(async (req, res) => {
    const r = await pool.query(`UPDATE bloqueos SET levantado = CURRENT_TIMESTAMP, levantado_por = $2 WHERE id = $1 AND levantado IS NULL RETURNING tipo, valor`, [req.params.id, req.usuario.id]);
    if (!r.rows[0]) return res.status(404).json({ message: 'El bloqueo ya no está activo' });
    await seg.registrarEvento(req, { tipo: 'desbloqueo', severidad: 'info', usuario_id: req.usuario.id, detalle: `Se levantó el bloqueo de ${r.rows[0].tipo} ${r.rows[0].valor}` });
    res.json({ message: 'Bloqueo levantado' });
}));
app.post('/api/admin/seguridad/sesiones/:id/revocar', requireAdmin, asyncRoute(async (req, res) => {
    if (req.sesion && Number(req.params.id) === Number(req.sesion.id)) return res.status(400).json({ message: 'Esa es tu sesión actual: usa Cerrar sesión' });
    await seg.revocarSesion(req.params.id, `revocada por ${req.usuario.nombre}`);
    await seg.registrarEvento(req, { tipo: 'sesion_revocada_admin', severidad: 'info', usuario_id: req.usuario.id, detalle: `Sesión #${req.params.id} revocada desde el panel` });
    res.json({ message: 'Sesión cerrada' });
}));

// Correos que "envió" el sistema (sin SMTP quedan en correos_salida):
// bienvenida, recuperación de contraseña y aviso de cambio de contraseña.
app.get('/api/admin/correos', requireAdmin, asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT id, para, asunto, tipo, fecha, estado, error, enviado, LEFT(cuerpo, 160) AS vista FROM correos_salida
         ORDER BY fecha DESC LIMIT 100`);
    res.json(r.rows);
}));
// ¿Está conectada la cuenta de Gmail? (para el aviso del panel)
app.get('/api/admin/correos/estado', requireAdmin, asyncRoute(async (req, res) => {
    if (!correo.configurado()) return res.json({ configurado: false, ok: false, motivo: 'Falta configurar la cuenta de Gmail de la tienda' });
    const v = await correo.verificar();
    res.json({ configurado: true, cuenta: correo.CFG.usuario, ...v });
}));
// Volver a mandar un correo (p. ej. tras corregir la contraseña de Gmail).
app.post('/api/admin/correos/:id/reenviar', requireAdmin, asyncRoute(async (req, res) => {
    if (!correo.configurado()) return res.status(400).json({ message: 'Primero hay que configurar la cuenta de Gmail de la tienda' });
    const r = await pool.query(`UPDATE correos_salida SET estado = 'pendiente', intentos = 0, error = NULL, fecha = CURRENT_TIMESTAMP
                                WHERE id = $1 RETURNING id`, [req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ message: 'Correo no encontrado' });
    await despacharCorreos();
    const e = await pool.query('SELECT estado, error FROM correos_salida WHERE id = $1', [req.params.id]);
    res.json({ message: e.rows[0].estado === 'enviado' ? 'Correo enviado' : `No se pudo enviar: ${e.rows[0].error || 'error desconocido'}`, ...e.rows[0] });
}));
app.get('/api/admin/correos/:id', requireAdmin, asyncRoute(async (req, res) => {
    const r = await pool.query('SELECT * FROM correos_salida WHERE id = $1', [req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ message: 'Correo no encontrado' });
    res.json(r.rows[0]);
}));

// =========================================================
// ADMIN: GARANTÍAS EXTENDIDAS
// =========================================================
function conVigencia(g) {
    const hoy = new Date(new Date().toDateString());
    return {
        ...g,
        vencida: g.estado === 'activa' && new Date(g.vence) < hoy,
        dias_restantes: Math.ceil((new Date(g.vence) - hoy) / 86400000),
    };
}

app.get('/api/admin/garantias', asyncRoute(async (req, res) => {
    const { estado, busqueda, tipo } = req.query;
    const cond = [];
    const vals = [];
    let i = 1;
    if (estado && estado !== 'Todas') {
        if (estado === 'vencida') cond.push(`(g.estado = 'vencida' OR (g.estado = 'activa' AND g.vence < CURRENT_DATE))`);
        else if (estado === 'activa') cond.push(`g.estado = 'activa' AND g.vence >= CURRENT_DATE`);
        else { cond.push(`g.estado = $${i++}`); vals.push(estado); }
    }
    if (tipo === 'incluida') cond.push('g.costo = 0');
    if (tipo === 'extendida') cond.push('g.costo > 0');
    if (busqueda) {
        cond.push(`(g.folio ILIKE $${i} OR g.codigo ILIKE $${i} OR c.nombre ILIKE $${i} OR c.correo ILIKE $${i} OR pr.nombre ILIKE $${i} OR ped.numero_orden ILIKE $${i})`);
        vals.push(`%${busqueda}%`); i++;
    }
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const r = await pool.query(
        `SELECT g.id, g.folio, g.codigo, g.plan, g.meses, g.costo, g.inicio, g.vence, g.estado,
                c.id AS cliente_id, c.nombre AS cliente_nombre, c.correo AS cliente_correo,
                pr.nombre AS producto, ped.id AS pedido_id, ped.numero_orden,
                (SELECT COUNT(*)::int FROM reclamos_garantia x WHERE x.garantia_id = g.id) AS reclamos,
                (SELECT x.id FROM reclamos_garantia x WHERE x.garantia_id = g.id AND x.estado IN ${SQL_ABIERTOS} LIMIT 1) AS reclamo_abierto
         FROM garantias g
         LEFT JOIN clientes c ON c.id = g.cliente_id
         LEFT JOIN productos pr ON pr.id = g.producto_id
         LEFT JOIN pedidos ped ON ped.id = g.pedido_id
         ${where} ORDER BY g.id DESC LIMIT 500`,
        vals
    );
    const conteos = (await pool.query(
        `SELECT COUNT(*) FILTER (WHERE estado='activa' AND vence >= CURRENT_DATE)::int AS activas,
                COUNT(*) FILTER (WHERE estado='activa' AND vence >= CURRENT_DATE AND vence < CURRENT_DATE + 30)::int AS por_vencer,
                COUNT(*) FILTER (WHERE costo > 0)::int AS extendidas,
                (SELECT COUNT(*)::int FROM reclamos_garantia WHERE estado IN ${SQL_ABIERTOS}) AS reclamos_abiertos
         FROM garantias`)).rows[0];
    res.json({ conteos, garantias: r.rows.map(conVigencia) });
}));

// Cola de reclamos
app.get('/api/admin/reclamos', asyncRoute(async (req, res) => {
    const { estado, busqueda } = req.query;
    const cond = []; const vals = []; let i = 1;
    if (!estado || estado === 'abiertos') cond.push(`r.estado IN ${SQL_ABIERTOS}`);
    else if (estado !== 'todos') { cond.push(`r.estado = $${i++}`); vals.push(estado); }
    if (busqueda) {
        cond.push(`(r.folio ILIKE $${i} OR g.folio ILIKE $${i} OR c.nombre ILIKE $${i} OR c.correo ILIKE $${i} OR pr.nombre ILIKE $${i} OR ped.numero_orden ILIKE $${i})`);
        vals.push(`%${busqueda}%`); i++;
    }
    const r = await pool.query(
        `SELECT r.id, r.folio, r.estado, r.resolucion, r.fecha, r.fecha_actualizacion, r.fecha_cierre,
                g.folio AS garantia_folio, g.plan, g.costo, c.nombre AS cliente_nombre, c.correo AS cliente_correo,
                pr.nombre AS producto, ped.numero_orden, u.nombre AS asignado_nombre,
                (SELECT m.autor FROM reclamo_mensajes m WHERE m.reclamo_id = r.id AND NOT m.interno ORDER BY m.fecha DESC, m.id DESC LIMIT 1) AS ultimo_autor
         FROM reclamos_garantia r JOIN garantias g ON g.id = r.garantia_id JOIN clientes c ON c.id = r.cliente_id
         LEFT JOIN productos pr ON pr.id = g.producto_id LEFT JOIN pedidos ped ON ped.id = g.pedido_id
         LEFT JOIN usuarios u ON u.id = r.asignado_a
         ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''}
         ORDER BY (r.estado IN ${SQL_ABIERTOS}) DESC, r.fecha_actualizacion DESC LIMIT 300`, vals);
    res.json(r.rows.map((x) => ({ ...x, dias: Math.floor((Date.now() - new Date(x.fecha).getTime()) / 86400000) })));
}));

app.get('/api/admin/reclamos/:id', asyncRoute(async (req, res) => {
    const r = (await pool.query(
        `SELECT r.*, g.folio AS garantia_folio, g.codigo, g.plan, g.meses, g.costo, g.inicio, g.vence, g.estado AS garantia_estado,
                c.id AS cliente_id, c.nombre AS cliente_nombre, c.correo AS cliente_correo, c.telefono AS cliente_telefono,
                pr.nombre AS producto, ped.id AS pedido_id, ped.numero_orden, ped.direccion_envio, ped.fecha_entrega,
                u.nombre AS asignado_nombre, uc.nombre AS cerrado_por_nombre
         FROM reclamos_garantia r JOIN garantias g ON g.id = r.garantia_id JOIN clientes c ON c.id = r.cliente_id
         LEFT JOIN productos pr ON pr.id = g.producto_id LEFT JOIN pedidos ped ON ped.id = g.pedido_id
         LEFT JOIN usuarios u ON u.id = r.asignado_a LEFT JOIN usuarios uc ON uc.id = r.cerrado_por
         WHERE r.id = $1`, [req.params.id])).rows[0];
    if (!r) return res.status(404).json({ message: 'Reclamo no encontrado' });
    const previos = await pool.query(
        `SELECT id, folio, estado, resolucion, fecha FROM reclamos_garantia WHERE garantia_id = $1 AND id <> $2 ORDER BY fecha DESC`, [r.garantia_id, r.id]);
    res.json({ ...r, abierto: RECLAMO_ABIERTOS.includes(r.estado), mensajes: await hiloReclamo(r.id, { conInternos: true }), previos: previos.rows });
}));

app.get('/api/admin/reclamos/:id/fotos/:fotoId', asyncRoute(async (req, res) => {
    const f = (await pool.query('SELECT tipo, datos FROM reclamo_adjuntos WHERE id = $1 AND reclamo_id = $2', [req.params.fotoId, req.params.id])).rows[0];
    if (!f) return res.status(404).end();
    res.set({ 'Content-Type': f.tipo, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' });
    res.send(Buffer.from(f.datos, 'base64'));
}));

// Responder al cliente (o dejar una nota interna que el cliente no ve).
app.post('/api/admin/reclamos/:id/mensajes', asyncRoute(async (req, res) => {
    const r = (await pool.query('SELECT id, folio, estado FROM reclamos_garantia WHERE id = $1', [req.params.id])).rows[0];
    if (!r) return res.status(404).json({ message: 'Reclamo no encontrado' });
    const texto = String(req.body.mensaje || '').trim();
    const interno = !!req.body.interno;
    let fotos;
    try { fotos = leerFotos(req.body.fotos); } catch (e) { return res.status(e.status || 400).json({ message: e.message }); }
    if (!texto && !fotos.length) return res.status(400).json({ message: 'Escribe un mensaje' });
    await guardarMensajeReclamo(pool, r.id, { autor: 'equipo', usuarioId: req.usuario.id, mensaje: texto, interno, fotos });
    if (!r.asignado_a) await pool.query('UPDATE reclamos_garantia SET asignado_a = COALESCE(asignado_a, $2) WHERE id = $1', [r.id, req.usuario.id]);
    if (!interno) await avisarClienteReclamo(req, r.id, { asunto: 'Respuesta a tu reclamo de garantía', texto: `El equipo de Kozmok te escribió:\n\n${texto}` });
    res.status(201).json({ message: interno ? 'Nota interna guardada' : 'Respuesta enviada al cliente' });
}));

// Avanzar etapa / cerrar / rechazar un reclamo.
app.put('/api/admin/reclamos/:id', asyncRoute(async (req, res) => {
    const estado = String(req.body.estado || '');
    const nota = String(req.body.nota || '').trim().slice(0, 2000);
    if (!RECLAMO_ESTADOS.includes(estado)) return res.status(400).json({ message: 'Etapa no válida' });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const r = (await client.query('SELECT * FROM reclamos_garantia WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
        if (!r) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Reclamo no encontrado' }); }
        if (!RECLAMO_ABIERTOS.includes(r.estado)) { await client.query('ROLLBACK'); return res.status(400).json({ message: `El reclamo ya está ${RECLAMO_TXT[r.estado].toLowerCase()}` }); }
        if (estado === r.estado) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'El reclamo ya está en esa etapa' }); }
        const cierra = estado === 'cerrado' || estado === 'rechazado';
        let resolucion = null;
        if (estado === 'cerrado') {
            resolucion = String(req.body.resolucion || '');
            if (!RESOLUCION_TXT[resolucion]) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Elige cómo se resolvió el reclamo' }); }
        }
        if (estado === 'rechazado') {
            resolucion = 'no_cubierto';
            if (nota.length < 10) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Explica al cliente por qué no procede (mínimo 10 caracteres)' }); }
        }
        await client.query(
            `UPDATE reclamos_garantia SET estado = $2, resolucion = COALESCE($3, resolucion), asignado_a = COALESCE(asignado_a, $4),
                    fecha_cierre = CASE WHEN $5 THEN CURRENT_TIMESTAMP ELSE fecha_cierre END,
                    cerrado_por = CASE WHEN $5 THEN $4 ELSE cerrado_por END, fecha_actualizacion = CURRENT_TIMESTAMP
             WHERE id = $1`, [r.id, estado, resolucion, req.usuario.id, cierra]);
        // Mensaje visible en el hilo con el cambio de etapa.
        const linea = `Etapa: ${RECLAMO_TXT[estado]}${estado === 'cerrado' ? ` · ${RESOLUCION_TXT[resolucion]}` : ''}${nota ? `\n${nota}` : ''}`;
        await guardarMensajeReclamo(client, r.id, { autor: 'sistema', usuarioId: req.usuario.id, mensaje: linea });
        // La garantía sigue cubriendo hasta su fecha, salvo que se reemplazó
        // el equipo o se reembolsó y así se indicó.
        let terminada = false;
        if (estado === 'cerrado' && ['reemplazo', 'reembolso'].includes(resolucion) && req.body.terminar_garantia) {
            await client.query(`UPDATE garantias SET estado = 'usada', resuelto_por = $2, resuelto_fecha = CURRENT_TIMESTAMP, resuelto_nota = $3 WHERE id = $1`,
                [r.garantia_id, req.usuario.id, `${RESOLUCION_TXT[resolucion]} (${'RG-' + (1000 + r.id)})`]);
            terminada = true;
        }
        await auditar(client, req, { accion: 'reclamo_garantia', entidad: 'reclamo_garantia', entidad_id: r.folio,
            antes: { estado: r.estado }, despues: { estado, resolucion, garantia_terminada: terminada } });
        await client.query('COMMIT');
        await avisarClienteReclamo(req, r.id, {
            asunto: estado === 'rechazado' ? 'Tu reclamo de garantía no procede' : estado === 'cerrado' ? 'Tu reclamo de garantía se cerró' : `Tu reclamo avanzó: ${RECLAMO_TXT[estado]}`,
            texto: `Tu reclamo ahora está: ${RECLAMO_TXT[estado]}${estado === 'cerrado' ? ` (${RESOLUCION_TXT[resolucion]})` : ''}.${nota ? `\n\n${nota}` : ''}`
                + (estado === 'cerrado' ? (terminada ? '\n\nCon esto la garantía de este producto queda concluida.' : '\n\nTu garantía sigue vigente hasta su fecha de vencimiento.') : ''),
        });
        res.json({ message: `Reclamo ${RECLAMO_TXT[estado].toLowerCase()}${terminada ? '; la garantía quedó concluida' : ''}` });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
}));

// Validar una garantía por su código (herramienta de mostrador)
app.get('/api/admin/garantias/validar/:codigo', asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT g.id, g.folio, g.codigo, g.plan, g.meses, g.costo, g.inicio, g.vence, g.estado,
                c.id AS cliente_id, c.nombre AS cliente_nombre, c.correo AS cliente_correo,
                pr.nombre AS producto, ped.numero_orden,
                (SELECT x.id FROM reclamos_garantia x WHERE x.garantia_id = g.id AND x.estado IN ${SQL_ABIERTOS} LIMIT 1) AS reclamo_abierto,
                (SELECT COUNT(*)::int FROM reclamos_garantia x WHERE x.garantia_id = g.id) AS reclamos
         FROM garantias g
         LEFT JOIN clientes c ON c.id = g.cliente_id
         LEFT JOIN productos pr ON pr.id = g.producto_id
         LEFT JOIN pedidos ped ON ped.id = g.pedido_id
         WHERE UPPER(g.codigo) = UPPER($1)`,
        [req.params.codigo.trim()]
    );
    if (r.rows.length === 0) return res.status(404).json({ message: 'No existe una garantía con ese código' });
    const g = conVigencia(r.rows[0]);
    g.valida = g.estado === 'activa' && !g.vencida;
    res.json(g);
}));

// Abrir un reclamo desde el mostrador (el cliente llegó con el equipo).
app.post('/api/admin/garantias/:id/reclamo', asyncRoute(async (req, res) => {
    const descripcion = String(req.body.descripcion || '').trim();
    if (descripcion.length < 10) return res.status(400).json({ message: 'Describe la falla (mínimo 10 caracteres)' });
    const g = (await pool.query('SELECT id, estado, vence, cliente_id FROM garantias WHERE id = $1', [req.params.id])).rows[0];
    if (!g) return res.status(404).json({ message: 'Garantía no encontrada' });
    if (!garantiaVigente(g)) return res.status(400).json({ message: 'La garantía no está vigente' });
    const abierto = await pool.query(`SELECT id, folio FROM reclamos_garantia WHERE garantia_id = $1 AND estado IN ${SQL_ABIERTOS}`, [g.id]);
    if (abierto.rows[0]) return res.status(400).json({ message: `Ya está abierto el reclamo ${abierto.rows[0].folio}`, id: abierto.rows[0].id });
    const rec = (await pool.query(
        `INSERT INTO reclamos_garantia (folio, garantia_id, cliente_id, descripcion, asignado_a) VALUES ('RG-TMP', $1, $2, $3, $4) RETURNING id`,
        [g.id, g.cliente_id, descripcion.slice(0, 4000), req.usuario.id])).rows[0];
    await pool.query(`UPDATE reclamos_garantia SET folio = 'RG-' || (1000 + id) WHERE id = $1`, [rec.id]);
    await guardarMensajeReclamo(pool, rec.id, { autor: 'sistema', usuarioId: req.usuario.id, mensaje: `Reclamo abierto en tienda por ${req.usuario.nombre}.\n${descripcion}` });
    await avisarClienteReclamo(req, rec.id, { asunto: 'Abrimos tu reclamo de garantía', texto: `Registramos tu reclamo en tienda:\n\n${descripcion}\n\nTe avisaremos de cada avance.` });
    res.status(201).json({ message: 'Reclamo abierto', id: rec.id });
}));

// Cancelar una garantía (p. ej. venta anulada) — no aplica a las vencidas.
app.put('/api/admin/garantias/:id', asyncRoute(async (req, res) => {
    const { estado } = req.body;
    if (estado !== 'cancelada') return res.status(400).json({ message: 'Desde aquí solo se puede cancelar una garantía; los reclamos se atienden en su caso' });
    const nota = String(req.body.nota || '').trim().slice(0, 800);
    if (nota.length < 5) return res.status(400).json({ message: 'Escribe el motivo de la cancelación' });
    const r = await pool.query(
        `UPDATE garantias SET estado = 'cancelada', resuelto_por = $2, resuelto_fecha = CURRENT_TIMESTAMP, resuelto_nota = $3
         WHERE id = $1 AND estado = 'activa' RETURNING folio`, [req.params.id, req.usuario.id, nota]);
    if (!r.rows.length) return res.status(400).json({ message: 'Solo se cancelan garantías activas' });
    await auditar(pool, req, { accion: 'garantia_cancelada', entidad: 'garantia', entidad_id: r.rows[0].folio, motivo: nota });
    res.json({ message: 'Garantía cancelada' });
}));

// =========================================================
// ADMIN: USUARIOS (equipo interno) + "Mi actividad"
// =========================================================

app.get('/api/admin/usuarios', asyncRoute(async (req, res) => {
    const result = await pool.query(
        `SELECT u.id, u.nombre, u.email, u.telefono, u.rol, u.activo, u.ultimo_login, u.dosf_metodo,
                (SELECT MAX(a.creado) FROM activaciones_usuario a WHERE a.usuario_id = u.id AND a.usado IS NULL AND a.expira > CURRENT_TIMESTAMP) AS activacion_enviada
         FROM usuarios u ORDER BY u.id ASC`);
    res.json(result.rows);
}));

// Catálogo de roles internos (para poblar el selector "Nueva cuenta")
app.get('/api/admin/roles', requireUsuario, asyncRoute(async (req, res) => {
    res.json(Object.entries(ROLES_INTERNOS).map(([clave, r]) => ({ clave, ...r })));
}));

app.post('/api/admin/usuarios', requireAdmin, asyncRoute(async (req, res) => {
    const { nombre, email, password, telefono, rol, activo } = req.body;
    if (!nombre || !email || !password) return res.status(400).json({ message: 'Nombre, email y contraseña son obligatorios' });
    if (!seg.correoValido(seg.normalizarCorreo(email))) return res.status(400).json({ message: 'El email no es válido' });
    const errPass = seg.validarPassword(password, { correo: email, nombre });
    if (errPass) return res.status(400).json({ message: errPass });
    if (!ROLES_INTERNOS[rol]) return res.status(400).json({ message: 'Rol no válido' });
    const existe = await pool.query('SELECT id FROM usuarios WHERE LOWER(email) = $1', [seg.normalizarCorreo(email)]);
    if (existe.rows.length > 0) return res.status(400).json({ message: 'El email ya está registrado' });
    // El código de dos pasos del panel llega a este correo: debe ser real.
    const dom = await correo_.dominioRecibeCorreo(seg.normalizarCorreo(email));
    if (!dom.ok) return res.status(400).json({ message: dom.motivo + (dom.sugerencia ? ` ¿Quisiste decir ${dom.sugerencia}?` : '') });

    const hash = await seg.hashPassword(password);
    const result = await pool.query(
        `INSERT INTO usuarios (nombre, email, password_hash, telefono, rol, activo, cambiar_password)
         VALUES ($1,$2,$3,$4,$5,$6, TRUE) RETURNING id, nombre, email, telefono, rol, activo`,
        [nombre, seg.normalizarCorreo(email), hash, telefono, rol, activo !== undefined ? activo : true]
    );
    const u = result.rows[0];
    // Bienvenida: dónde entrar y qué esperar. La contraseña NO va en el
    // correo (se la da quien creó la cuenta) y se cambia al primer acceso.
    const enlace = `${urlPublica(req)}${panel.url('/admin/login.html')}`;
    await enviarCorreo(pool, {
        para: u.email, tipo: 'registro',
        asunto: 'Te dieron acceso al panel de Kozmok',
        cuerpo: `Hola ${u.nombre}:\n\n${req.usuario.nombre} creó tu cuenta en el panel de Kozmok con el rol de ${ROLES_INTERNOS[rol].nombre}.\n\n`
            + `- Usuario: ${u.email}\n- Contraseña: la temporal que te dio ${req.usuario.nombre}\n\n`
            + 'Al entrar por primera vez te pediremos cambiarla por una que solo tú conozcas. '
            + (DOSF.panelObligatorio ? 'Además, cada vez que entres te mandaremos a este correo un código de verificación en dos pasos.\n\n' : '\n\n')
            + `Entra aquí: ${enlace}\n\nSi no esperabas este correo, avísale a un administrador de Kozmok.`,
        boton: { texto: 'Entrar al panel', url: enlace },
    });
    res.status(201).json({ message: `Cuenta creada. Le mandamos un correo de bienvenida a ${u.email}; al entrar por primera vez se le pedirá cambiar la contraseña.`, usuario: u });
}));

// ---------------------------------------------------------
// Activar / desactivar cuentas del equipo (solo admin).
//   Activar: no se activa al instante. Se manda un enlace al correo de la
//   persona (vence en 48 h, sirve una vez); al abrirlo crea su propia
//   contraseña y la cuenta queda activa. Así se comprueba que el correo es
//   suyo (ahí le llega el código de dos pasos) y nadie más sabe la contraseña.
//   Desactivar: deja de poder entrar al momento y se cierran sus sesiones.
// ---------------------------------------------------------
const ACTIVACION_HORAS = 48;
app.post('/api/admin/usuarios/:id/activar', requireAdmin, asyncRoute(async (req, res) => {
    const u = (await pool.query('SELECT id, nombre, email, rol, activo FROM usuarios WHERE id = $1', [req.params.id])).rows[0];
    if (!u) return res.status(404).json({ message: 'Usuario no encontrado' });
    if (u.activo) return res.status(400).json({ message: `${u.nombre} ya está activo` });
    if (!correo_.configurado()) return res.status(400).json({ message: 'El correo del sistema no está configurado (SMTP en el .env): no se puede mandar el enlace de activación' });
    const dom = await correo_.dominioRecibeCorreo(seg.normalizarCorreo(u.email));
    if (!dom.ok) return res.status(400).json({ message: `No se puede mandar el enlace a ${u.email}: ${dom.motivo}` });
    const recientes = await pool.query(`SELECT COUNT(*)::int AS n FROM activaciones_usuario WHERE usuario_id = $1 AND creado > CURRENT_TIMESTAMP - INTERVAL '1 hour'`, [u.id]);
    if (recientes.rows[0].n >= 5) return res.status(429).json({ message: 'Ya se mandaron 5 enlaces en la última hora. Espera un poco o pide que revise su carpeta de spam.' });

    // El enlace anterior deja de servir: solo vale el último.
    await pool.query('UPDATE activaciones_usuario SET usado = CURRENT_TIMESTAMP WHERE usuario_id = $1 AND usado IS NULL', [u.id]);
    const token = crypto.randomBytes(32).toString('base64url');
    await pool.query(
        `INSERT INTO activaciones_usuario (usuario_id, token_hash, expira, creado_por, ip)
         VALUES ($1, $2, CURRENT_TIMESTAMP + ($3 || ' hours')::interval, $4, $5)`,
        [u.id, seg.sha256(token), String(ACTIVACION_HORAS), req.usuario.id, seg.ipDe(req)]);
    const enlace = `${urlPublica(req)}${panel.url('/admin/activar.html')}?token=${token}`;
    await enviarCorreo(pool, {
        para: u.email, tipo: 'registro',
        asunto: 'Activa tu cuenta del panel de Kozmok',
        cuerpo: `Hola ${u.nombre}:\n\n${req.usuario.nombre} activó tu acceso al panel de Kozmok con el rol de ${(ROLES_INTERNOS[u.rol] || {}).nombre || u.rol}.\n\n`
            + `Para terminar, abre este enlace y crea tu contraseña (vence en ${ACTIVACION_HORAS} horas y solo sirve una vez):\n${enlace}\n\n`
            + 'Si no esperabas este correo, ignóralo: la cuenta no se activa hasta que abras el enlace.',
        boton: { texto: 'Activar mi cuenta', url: enlace },
    });
    await seg.registrarEvento(req, { tipo: 'cuenta_equipo', severidad: 'info', usuario_id: u.id, detalle: `${req.usuario.nombre} mandó el enlace de activación a ${u.nombre} (${u.email})` });
    res.json({ message: `Le mandamos a ${u.email} un enlace para activar su cuenta (vence en ${ACTIVACION_HORAS} horas). Quedará activa cuando cree su contraseña.` });
}));

app.post('/api/admin/usuarios/:id/desactivar', requireAdmin, asyncRoute(async (req, res) => {
    if (String(req.params.id) === String(req.usuario.id)) return res.status(400).json({ message: 'No puedes desactivar tu propia cuenta' });
    const u = (await pool.query('SELECT id, nombre, email, rol, activo FROM usuarios WHERE id = $1', [req.params.id])).rows[0];
    if (!u) return res.status(404).json({ message: 'Usuario no encontrado' });
    if (!u.activo) {
        // Si tenía un enlace de activación pendiente, se cancela.
        const c = await pool.query('UPDATE activaciones_usuario SET usado = CURRENT_TIMESTAMP WHERE usuario_id = $1 AND usado IS NULL RETURNING id', [u.id]);
        return res.json({ message: c.rowCount ? `Se canceló el enlace de activación de ${u.nombre}` : `${u.nombre} ya estaba inactivo` });
    }
    if (u.rol === 'admin') {
        const otros = await pool.query("SELECT COUNT(*)::int AS n FROM usuarios WHERE rol = 'admin' AND activo AND id <> $1", [u.id]);
        if (!otros.rows[0].n) return res.status(400).json({ message: 'Debe quedar al menos un administrador activo' });
    }
    await pool.query('UPDATE usuarios SET activo = FALSE WHERE id = $1', [u.id]);
    await pool.query('UPDATE activaciones_usuario SET usado = CURRENT_TIMESTAMP WHERE usuario_id = $1 AND usado IS NULL', [u.id]);
    const cerradas = await seg.revocarSesionesDe('usuario', u.id, 'cuenta desactivada');
    await seg.registrarEvento(req, { tipo: 'cuenta_equipo', severidad: 'media', usuario_id: u.id, detalle: `${req.usuario.nombre} desactivó la cuenta de ${u.nombre}; ${cerradas} sesión(es) cerradas` });
    await enviarCorreo(pool, {
        para: u.email, tipo: 'seguridad',
        asunto: 'Tu acceso al panel de Kozmok se desactivó',
        cuerpo: `Hola ${u.nombre}:\n\n${req.usuario.nombre} desactivó tu cuenta del panel de Kozmok, así que ya no puedes entrar. Si crees que es un error, habla con un administrador.`,
    });
    res.json({ message: `Cuenta de ${u.nombre} desactivada${cerradas ? `; se cerraron ${cerradas} sesión(es)` : ''}` });
}));

// Cambiar el rol de un usuario interno (solo admin). El admin no puede
// quitarse a sí mismo el rol de administrador para no quedarse fuera.
app.put('/api/admin/usuarios/:id/rol', requireAdmin, asyncRoute(async (req, res) => {
    const { rol } = req.body;
    if (!ROLES_INTERNOS[rol]) return res.status(400).json({ message: 'Rol no válido (admin, ventas, logistica o soporte)' });
    if (String(req.params.id) === String(req.usuario.id) && rol !== 'admin') {
        return res.status(400).json({ message: 'No puedes quitarte tu propio rol de administrador' });
    }
    const r = await pool.query('UPDATE usuarios SET rol = $1 WHERE id = $2 RETURNING id, nombre, email, rol, activo', [rol, req.params.id]);
    if (r.rows.length === 0) return res.status(404).json({ message: 'Usuario no encontrado' });
    res.json({ message: `Rol actualizado a ${ROLES_INTERNOS[rol].nombre}`, usuario: r.rows[0] });
}));

// GET /usuarios/rol: rol del usuario con sesión y sus permisos (lo que
// arma el menú dinámico).
app.get('/api/usuarios/rol', requireUsuario, (req, res) => {
    const rol = req.usuario.rol;
    res.json({ rol, nombre: (ROLES_INTERNOS[rol] || {}).nombre || rol, permisos: PERMISOS[rol] || [] });
});

app.get('/api/usuarios/:id/actividad', requireUsuario, asyncRoute(async (req, res) => {
    const result = await pool.query(`
        SELECT i.fecha, c.nombre AS cliente, i.tipo, i.descripcion
        FROM interacciones i JOIN clientes c ON i.cliente_id = c.id
        WHERE i.usuario_id = $1 ORDER BY i.fecha DESC LIMIT 100
    `, [req.params.id]);
    res.json(result.rows);
}));

// =========================================================
app.get('/api', (req, res) => res.json({ status: 'ok', message: 'API Kozmok activa' }));

// =========================================================
// ETAPA 4 · CARRITO Y SUS AGREGADOS
//   Pagos, promociones, impuestos, monedero, atención a clientes y
//   autenticación con los nombres de ruta del documento de la etapa.
// =========================================================

// Quién hace la llamada: cliente de la tienda o usuario interno. Para las
// rutas que comparten los dos (pagos, tickets). Si el navegador tiene las
// dos sesiones abiertas, las pantallas del panel mandan "X-Kz-Panel: 1"
// para que gane la del equipo; la tienda usa la del cliente.
async function quienLlama(req) {
    const orden = req.headers['x-kz-panel'] === '1' ? ['usuario', 'cliente'] : ['cliente', 'usuario'];
    for (const tipo of orden) {
        const s = await seg.leerSesion(req, tipo);
        if (!s) continue;
        if (tipo === 'cliente') {
            const r = await pool.query(`SELECT id, nombre, correo FROM clientes WHERE id = $1 AND estado_cliente = 'activo'`, [s.cliente_id]);
            if (r.rows[0]) return { tipo: 'cliente', ...r.rows[0] };
        } else {
            const r = await pool.query('SELECT id, nombre, email, rol, activo FROM usuarios WHERE id = $1', [s.usuario_id]);
            if (r.rows[0] && r.rows[0].activo) return { tipo: 'usuario', ...r.rows[0] };
        }
    }
    return null;
}
const requireSesion = async (req, res, next) => {
    try {
        req.quien = await quienLlama(req);
        if (!req.quien) return res.status(401).json({ message: 'Inicia sesión para continuar' });
        next();
    } catch { res.status(401).json({ message: 'Inicia sesión para continuar' }); }
};
// Para rutas públicas del documento que modifican configuración (POST /promociones,
// PUT /impuestos/{id}...): solo usuarios internos con permiso de esa sección.
const requireInterno = (clave) => async (req, res, next) => {
    try {
        const q = await quienLlama(req);
        if (!q || q.tipo !== 'usuario') return res.status(401).json({ message: 'Requiere sesión del equipo interno' });
        if (!puedeVer(q.rol, clave)) return res.status(403).json({ message: 'Tu rol no tiene acceso a esta sección' });
        req.usuario = q;
        next();
    } catch { res.status(401).json({ message: 'No autenticado' }); }
};

// ---------------------------------------------------------
// 4.1.2 PAGOS
//   POST /pagos/procesar  (arriba, junto con POST /pedidos)
//   GET  /pagos/{id}      el pago y su pedido
// ---------------------------------------------------------
const SELECT_PAGO = `
    SELECT pg.*, p.numero_orden, p.origen, p.estado AS pedido_estado, p.subtotal, p.descuento, p.descuento_promocion,
           p.impuestos, p.impuestos_detalle, p.envio, p.total, p.cliente_id, p.pago_vence, p.fecha_pedido,
           COALESCE(c.nombre, 'Cliente eliminado') AS cliente_nombre, c.correo AS cliente_correo
    FROM pagos pg
    JOIN pedidos p ON p.id = pg.pedido_id
    LEFT JOIN clientes c ON c.id = p.cliente_id`;

app.get('/api/pagos/:id', requireSesion, asyncRoute(async (req, res) => {
    const r = await pool.query(`${SELECT_PAGO} WHERE pg.id = $1`, [req.params.id]);
    if (!r.rows.length) return res.status(404).json({ message: 'Pago no encontrado' });
    const pago = r.rows[0];
    if (req.quien.tipo === 'cliente' && Number(pago.cliente_id) !== Number(req.quien.id)) {
        return res.status(403).json({ message: 'Este pago no es de tu cuenta' });
    }
    res.json(pago);
}));
// Pago de un pedido (atajo usado por el comprobante y el detalle del pedido).
app.get('/api/pedidos/:id/pago', requireSesion, asyncRoute(async (req, res) => {
    const r = await pool.query(`${SELECT_PAGO} WHERE pg.pedido_id = $1`, [req.params.id]);
    if (!r.rows.length) return res.status(404).json({ message: 'Pago no encontrado' });
    if (req.quien.tipo === 'cliente' && Number(r.rows[0].cliente_id) !== Number(req.quien.id)) {
        return res.status(403).json({ message: 'Este pago no es de tu cuenta' });
    }
    res.json(r.rows[0]);
}));

// Panel: listado de pagos con filtros y totales.
app.get('/api/admin/pagos', asyncRoute(async (req, res) => {
    const { estado, metodo, busqueda, desde, hasta } = req.query;
    const cond = [], v = [];
    if (estado) { v.push(estado); cond.push(`pg.estado = $${v.length}`); }
    if (metodo) { v.push(metodo); cond.push(`pg.metodo_pago = $${v.length}`); }
    if (busqueda) { v.push(`%${busqueda}%`); cond.push(`(p.numero_orden ILIKE $${v.length} OR c.nombre ILIKE $${v.length} OR pg.referencia ILIKE $${v.length})`); }
    if (desde) { v.push(desde); cond.push(`pg.fecha >= $${v.length}::date`); }
    if (hasta) { v.push(hasta); cond.push(`pg.fecha < $${v.length}::date + 1`); }
    const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
    const [rows, tot] = await Promise.all([
        pool.query(`${SELECT_PAGO} ${where} ORDER BY pg.fecha DESC LIMIT 300`, v),
        pool.query(`SELECT pg.metodo_pago, pg.estado, COUNT(*)::int AS n, COALESCE(SUM(pg.monto),0) AS monto
                    FROM pagos pg JOIN pedidos p ON p.id = pg.pedido_id LEFT JOIN clientes c ON c.id = p.cliente_id
                    ${where} GROUP BY pg.metodo_pago, pg.estado`, v),
    ]);
    const resumen = { cobrado: 0, pendiente: 0, reembolsado: 0, pagos: 0, por_metodo: {} };
    for (const t of tot.rows) {
        const m = Number(t.monto);
        resumen.pagos += t.n;
        if (t.estado === 'pagado') { resumen.cobrado += m; resumen.por_metodo[t.metodo_pago] = (resumen.por_metodo[t.metodo_pago] || 0) + m; }
        if (t.estado === 'pendiente') resumen.pendiente += m;
        if (t.estado === 'reembolsado') resumen.reembolsado += m;
    }
    ['cobrado', 'pendiente', 'reembolsado'].forEach((k) => { resumen[k] = redondear(resumen[k]); });
    Object.keys(resumen.por_metodo).forEach((k) => { resumen.por_metodo[k] = redondear(resumen.por_metodo[k]); });
    res.json({ resumen, pagos: rows.rows });
}));

// ---------------------------------------------------------
// 4.1.4 PROMOCIONES
//   GET  /promociones          vigentes (tienda) · ?todas=1 con sesión interna
//   POST /promociones          alta (equipo con permiso "promociones")
//   PUT  /promociones/{id}     edición
//   Panel: /admin/promociones (GET, POST, PUT, DELETE)
// ---------------------------------------------------------
function leerPromocion(b) {
    const tipo = b.tipo_descuento === 'monto' ? 'monto' : 'porcentaje';
    // Las de antes (categoría / un producto) se guardan con el formato nuevo.
    let alcance = ['todos', 'filtro', 'seleccion', 'categoria', 'producto'].includes(b.alcance) ? b.alcance : 'todos';
    let productosIds = Array.isArray(b.productos_ids) ? b.productos_ids : null;
    if (alcance === 'categoria') alcance = 'filtro';
    if (alcance === 'producto') { alcance = 'seleccion'; if (!productosIds && b.producto_id) productosIds = [b.producto_id]; }
    const ids = [...new Set((productosIds || []).map((n) => Math.floor(Number(n))).filter((n) => n > 0))];
    const valor = Number(b.valor);
    const p = {
        nombre: String(b.nombre || '').trim().slice(0, 100),
        descripcion: b.descripcion ? String(b.descripcion).slice(0, 300) : null,
        tipo_descuento: tipo, valor, alcance,
        categoria_id: alcance === 'filtro' ? Number(b.categoria_id) || null : null,
        marca: alcance === 'filtro' && b.marca ? String(b.marca).trim().slice(0, 80) || null : null,
        texto: alcance === 'filtro' && b.texto ? String(b.texto).split(',').map((w) => w.trim()).filter(Boolean).join(', ').slice(0, 120) || null : null,
        producto_id: null,
        productos_ids: alcance === 'seleccion' ? ids : null,
        fecha_inicio: b.fecha_inicio, fecha_fin: b.fecha_fin,
        estado: b.estado === 'inactiva' ? 'inactiva' : 'activa',
        mostrar_banner: b.mostrar_banner !== false,
    };
    if (!p.nombre) throw new Error('El nombre de la promoción es obligatorio');
    if (!(valor > 0)) throw new Error('El valor del descuento debe ser mayor a cero');
    if (tipo === 'porcentaje' && valor > 90) throw new Error('El porcentaje no puede pasar de 90%');
    if (alcance === 'filtro' && !p.categoria_id && !p.marca && !p.texto) throw new Error('Elige al menos una categoría, una marca o palabras del nombre');
    if (alcance === 'seleccion' && !ids.length) throw new Error('Elige al menos un producto');
    if (alcance === 'seleccion' && ids.length > 300) throw new Error('Máximo 300 productos por promoción');
    if (!p.fecha_inicio || !p.fecha_fin) throw new Error('Indica la vigencia (inicio y fin)');
    if (new Date(p.fecha_fin) <= new Date(p.fecha_inicio)) throw new Error('La fecha de fin debe ser posterior al inicio');
    return p;
}
const SELECT_PROMO = `
    SELECT pr.*, c.nombre AS categoria_nombre, p.nombre AS producto_nombre, u.nombre AS usuario_nombre,
           CASE WHEN pr.estado = 'inactiva' THEN 'inactiva'
                WHEN pr.fecha_fin < CURRENT_TIMESTAMP THEN 'vencida'
                WHEN pr.fecha_inicio > CURRENT_TIMESTAMP THEN 'programada'
                ELSE 'vigente' END AS situacion,
           (SELECT COUNT(DISTINCT pi.pedido_id)::int FROM pedido_items pi JOIN pedidos pe ON pe.id = pi.pedido_id
             WHERE pi.promocion_id = pr.id AND pe.estado <> 'cancelado') AS pedidos,
           (SELECT COALESCE(SUM(pi.descuento),0) FROM pedido_items pi JOIN pedidos pe ON pe.id = pi.pedido_id
             WHERE pi.promocion_id = pr.id AND pe.estado <> 'cancelado') AS descuento_otorgado
    FROM promociones pr
    LEFT JOIN categorias c ON c.id = pr.categoria_id
    LEFT JOIN productos p ON p.id = pr.producto_id
    LEFT JOIN usuarios u ON u.id = pr.usuario_id`;

const listarPromociones = asyncRoute(async (req, res) => {
    const q = await quienLlama(req).catch(() => null);
    const todas = (req.query.todas === '1' || req.path.startsWith('/api/admin')) && q && q.tipo === 'usuario';
    if (!todas) {
        // tienda: solo las vigentes, con cuántos productos aplican
        const promos = await promocionesVigentes();
        return res.json(promos.map((pr) => ({
            id: pr.id, nombre: pr.nombre, descripcion: pr.descripcion, tipo_descuento: pr.tipo_descuento, valor: pr.valor,
            alcance: pr.alcance, categoria_id: pr.categoria_id, categoria_nombre: pr.categoria_nombre,
            producto_id: pr.producto_id, producto_nombre: pr.producto_nombre, marca: pr.marca, texto: pr.texto,
            donde: dondePromo(pr),
            fecha_inicio: pr.fecha_inicio, fecha_fin: pr.fecha_fin, mostrar_banner: pr.mostrar_banner,
            productos: pr.productos,
        })));
    }
    const r = await pool.query(`${SELECT_PROMO} ORDER BY pr.fecha_fin DESC, pr.id DESC`);
    res.json((await adjuntarAlcance(pool, r.rows)).map((pr) => ({ ...pr, donde: dondePromo(pr) })));
});
// Fechas de una promoción: el inicio no puede quedar antes de hoy (no se
// "reescribe" el pasado: los pedidos de esos días se cobraron sin ella) y el
// fin no puede quedar en el pasado. Si ya empezó, su inicio no cambia.
const inicioDeHoy = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
function revisarFechasPromo(p, actual = null) {
    const yaEmpezo = actual && new Date(actual.fecha_inicio) <= new Date();
    if (yaEmpezo) p.fecha_inicio = actual.fecha_inicio;
    else if (new Date(p.fecha_inicio) < inicioDeHoy()) throw new Error('La fecha de inicio no puede ser anterior a hoy');
    if (new Date(p.fecha_fin) < inicioDeHoy()) throw new Error('La fecha de término no puede ser anterior a hoy');
    if (new Date(p.fecha_fin) <= new Date(p.fecha_inicio)) throw new Error('La fecha de fin debe ser posterior al inicio');
}
// La selección solo puede tener productos que existen; el filtro, al menos uno que entre.
async function revisarProductosPromo(p, revisarFiltro = true) {
    if (p.alcance === 'seleccion') {
        const ok = (await pool.query(`SELECT id FROM productos WHERE id IN (${p.productos_ids.join(',')})`)).rows.map((x) => x.id);
        p.productos_ids = p.productos_ids.filter((id) => ok.includes(id));
        if (!p.productos_ids.length) throw new Error('Los productos elegidos ya no existen');
    }
    if (p.alcance === 'filtro' && p.marca) {
        // La marca se guarda como está escrita en el catálogo ("Logitech", no "logitech").
        const m = (await pool.query('SELECT DISTINCT marca FROM productos WHERE marca IS NOT NULL')).rows.find((x) => sinAcentos(x.marca) === sinAcentos(p.marca));
        if (m) p.marca = m.marca;
    }
    if (p.alcance === 'filtro' && revisarFiltro) {
        const [x] = await adjuntarAlcance(pool, [{ id: 0, ...p }]);
        if (!x.productos) throw new Error('Ningún producto activo coincide con ese filtro: revisa la categoría, la marca o las palabras');
    }
}
async function guardarSeleccionPromo(id, p) {
    await pool.query('DELETE FROM promocion_productos WHERE promocion_id = $1', [id]);
    if (p.alcance !== 'seleccion') return;
    const vals = p.productos_ids.map((pid) => `(${Math.floor(Number(id))}, ${pid})`).join(',');
    await pool.query(`INSERT INTO promocion_productos (promocion_id, producto_id) VALUES ${vals} ON CONFLICT DO NOTHING`);
}
const crearPromocion = asyncRoute(async (req, res) => {
    let p; try { p = leerPromocion(req.body); revisarFechasPromo(p); } catch (e) { return res.status(400).json({ message: seg.mensajeSeguro(e) }); }
    try { await revisarProductosPromo(p); } catch (e) { return res.status(400).json({ message: seg.mensajeSeguro(e) }); }
    const r = await pool.query(
        `INSERT INTO promociones (nombre, descripcion, tipo_descuento, valor, alcance, categoria_id, producto_id, marca, texto, fecha_inicio, fecha_fin, estado, mostrar_banner, usuario_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [p.nombre, p.descripcion, p.tipo_descuento, p.valor, p.alcance, p.categoria_id, p.producto_id, p.marca, p.texto, p.fecha_inicio, p.fecha_fin, p.estado, p.mostrar_banner, req.usuario.id]);
    await guardarSeleccionPromo(r.rows[0].id, p);
    const full = await pool.query(`${SELECT_PROMO} WHERE pr.id = $1`, [r.rows[0].id]);
    await adjuntarAlcance(pool, full.rows);
    full.rows[0].donde = dondePromo(full.rows[0]);
    avisarPronto();   // si ya empezó, el boletín sale en unos segundos
    res.status(201).json({ message: 'Promoción creada', promocion: full.rows[0] });
});
const editarPromocion = asyncRoute(async (req, res) => {
    const cur = await pool.query('SELECT * FROM promociones WHERE id = $1', [req.params.id]);
    if (!cur.rows.length) return res.status(404).json({ message: 'Promoción no encontrada' });
    let p;
    try {
        const actual = { ...cur.rows[0] };
        if (actual.alcance === 'seleccion' && req.body.productos_ids === undefined)
            actual.productos_ids = (await pool.query('SELECT producto_id FROM promocion_productos WHERE promocion_id = $1', [req.params.id])).rows.map((x) => x.producto_id);
        p = leerPromocion({ ...actual, ...req.body });
        await revisarProductosPromo(p, ['alcance', 'categoria_id', 'marca', 'texto'].some((k) => req.body[k] !== undefined));
        // Solo se revisan las fechas si se cambian (activar/desactivar una vencida sigue funcionando).
        if (req.body.fecha_inicio !== undefined || req.body.fecha_fin !== undefined) revisarFechasPromo(p, cur.rows[0]);
    } catch (e) { return res.status(400).json({ message: seg.mensajeSeguro(e) }); }
    await pool.query(
        `UPDATE promociones SET nombre=$1, descripcion=$2, tipo_descuento=$3, valor=$4, alcance=$5, categoria_id=$6, producto_id=$7,
             marca=$8, texto=$9, fecha_inicio=$10, fecha_fin=$11, estado=$12, mostrar_banner=$13 WHERE id=$14`,
        [p.nombre, p.descripcion, p.tipo_descuento, p.valor, p.alcance, p.categoria_id, p.producto_id, p.marca, p.texto, p.fecha_inicio, p.fecha_fin, p.estado, p.mostrar_banner, req.params.id]);
    await guardarSeleccionPromo(req.params.id, p);
    const full = await pool.query(`${SELECT_PROMO} WHERE pr.id = $1`, [req.params.id]);
    await adjuntarAlcance(pool, full.rows);
    full.rows[0].donde = dondePromo(full.rows[0]);
    avisarPronto();
    res.json({ message: 'Promoción actualizada', promocion: full.rows[0] });
});
app.get('/api/promociones', listarPromociones);
app.post('/api/promociones', requireInterno('promociones'), crearPromocion);
app.put('/api/promociones/:id', requireInterno('promociones'), editarPromocion);
app.get('/api/admin/promociones', listarPromociones);
app.post('/api/admin/promociones', crearPromocion);
app.put('/api/admin/promociones/:id', editarPromocion);
app.delete('/api/admin/promociones/:id', asyncRoute(async (req, res) => {
    // Si ya se usó en pedidos se desactiva (para no perder el historial); si no, se borra.
    const usada = await pool.query('SELECT 1 FROM pedido_items WHERE promocion_id = $1 LIMIT 1', [req.params.id]);
    if (usada.rows.length) {
        await pool.query(`UPDATE promociones SET estado = 'inactiva' WHERE id = $1`, [req.params.id]);
        return res.json({ message: 'La promoción ya se usó en pedidos: se desactivó en lugar de borrarse' });
    }
    const r = await pool.query('DELETE FROM promociones WHERE id = $1', [req.params.id]);
    if (!r.rowCount) return res.status(404).json({ message: 'Promoción no encontrada' });
    res.json({ message: 'Promoción eliminada' });
}));

// ---------------------------------------------------------
// 4.1.5 IMPUESTOS (configurador del cálculo)
//   GET  /impuestos         activos (tienda) · ?todos=1 con sesión interna
//   POST /impuestos         alta (permiso "impuestos")
//   PUT  /impuestos/{id}    edición
// ---------------------------------------------------------
function leerImpuesto(b) {
    const i = {
        nombre: String(b.nombre || '').trim().slice(0, 60),
        porcentaje: Number(b.porcentaje),
        descripcion: b.descripcion ? String(b.descripcion).slice(0, 200) : null,
        estado: b.estado === 'inactivo' ? 'inactivo' : 'activo',
    };
    if (!i.nombre) throw new Error('El nombre del impuesto es obligatorio');
    if (!(i.porcentaje >= 0 && i.porcentaje <= 100)) throw new Error('El porcentaje debe estar entre 0 y 100');
    return i;
}
const listarImpuestos = asyncRoute(async (req, res) => {
    const q = await quienLlama(req).catch(() => null);
    const todos = (req.query.todos === '1' || req.path.startsWith('/api/admin')) && q && q.tipo === 'usuario';
    const r = await pool.query(`SELECT * FROM impuestos ${todos ? '' : "WHERE estado = 'activo'"} ORDER BY id`);
    const filas = r.rows.map((x) => ({ ...x, porcentaje: Number(x.porcentaje) }));
    const tasa = filas.filter((x) => x.estado === 'activo').reduce((a, x) => a + x.porcentaje, 0);
    // ejemplo del documento: subtotal 1000 -> total con impuestos
    res.json(todos ? { impuestos: filas, tasa_total: tasa, ejemplo: { subtotal: 1000, impuesto: redondear(1000 * tasa / 100), total: redondear(1000 * (1 + tasa / 100)) } } : filas);
});
const crearImpuesto = asyncRoute(async (req, res) => {
    let i; try { i = leerImpuesto(req.body); } catch (e) { return res.status(400).json({ message: seg.mensajeSeguro(e) }); }
    try {
        const r = await pool.query(`INSERT INTO impuestos (nombre, porcentaje, descripcion, estado) VALUES ($1,$2,$3,$4) RETURNING *`,
            [i.nombre, i.porcentaje, i.descripcion, i.estado]);
        res.status(201).json({ message: 'Impuesto creado', impuesto: r.rows[0] });
    } catch (e) {
        if (e.code === '23505') return res.status(400).json({ message: 'Ya existe un impuesto con ese nombre' });
        throw e;
    }
});
const editarImpuesto = asyncRoute(async (req, res) => {
    const cur = await pool.query('SELECT * FROM impuestos WHERE id = $1', [req.params.id]);
    if (!cur.rows.length) return res.status(404).json({ message: 'Impuesto no encontrado' });
    let i; try { i = leerImpuesto({ ...cur.rows[0], ...req.body }); } catch (e) { return res.status(400).json({ message: seg.mensajeSeguro(e) }); }
    try {
        const r = await pool.query(`UPDATE impuestos SET nombre=$1, porcentaje=$2, descripcion=$3, estado=$4 WHERE id=$5 RETURNING *`,
            [i.nombre, i.porcentaje, i.descripcion, i.estado, req.params.id]);
        res.json({ message: 'Impuesto actualizado', impuesto: r.rows[0] });
    } catch (e) {
        if (e.code === '23505') return res.status(400).json({ message: 'Ya existe un impuesto con ese nombre' });
        throw e;
    }
});
app.get('/api/impuestos', listarImpuestos);
app.post('/api/impuestos', requireInterno('impuestos'), crearImpuesto);
app.put('/api/impuestos/:id', requireInterno('impuestos'), editarImpuesto);
app.get('/api/admin/impuestos', listarImpuestos);
app.post('/api/admin/impuestos', crearImpuesto);
app.put('/api/admin/impuestos/:id', editarImpuesto);
app.delete('/api/admin/impuestos/:id', asyncRoute(async (req, res) => {
    // Los pedidos guardan su propio desglose (impuestos_detalle), así que borrar no altera el historial.
    const r = await pool.query('DELETE FROM impuestos WHERE id = $1', [req.params.id]);
    if (!r.rowCount) return res.status(404).json({ message: 'Impuesto no encontrado' });
    res.json({ message: 'Impuesto eliminado' });
}));

// ---------------------------------------------------------
// MONEDERO (cliente)
//   GET  /monedero              saldo + movimientos
//   POST /monedero/recargar     { monto, metodo: tarjeta | paypal | transferencia }
// ---------------------------------------------------------
// Límites del monedero (reglamento en terminos.html#monedero). Sirven
// contra el lavado de dinero y el uso de tarjetas robadas: topes por
// operación, por día y por mes, saldo máximo y pocas recargas pendientes.
const MON = {
    recargaMin: Number(process.env.MONEDERO_RECARGA_MIN) || 50,
    recargaMax: Number(process.env.MONEDERO_RECARGA_MAX) || 10000,     // por operación
    diaMax: Number(process.env.MONEDERO_DIA_MAX) || 15000,              // suma de recargas en 24 h
    diaOps: Number(process.env.MONEDERO_DIA_OPERACIONES) || 3,          // recargas en 24 h
    mesMax: Number(process.env.MONEDERO_MES_MAX) || 30000,              // suma de recargas del mes
    saldoMax: Number(process.env.MONEDERO_SALDO_MAX) || 30000,          // saldo + recargas en camino
    pendientesMax: Number(process.env.MONEDERO_TRANSFERENCIAS_PENDIENTES) || 2,   // transferencias sin confirmar
    pendienteDias: Number(process.env.MONEDERO_TRANSFERENCIA_DIAS) || 3,          // después se cancelan solas
    ajusteUmbral: Number(process.env.MONEDERO_AJUSTE_UMBRAL) || 500,    // arriba de esto, segunda firma
};
// Cifras del reglamento (las muestra terminos.html, así el texto legal
// siempre dice lo mismo que el sistema aplica).
app.get('/api/reglamento', (req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json({
        monedero: { recarga_min: MON.recargaMin, recarga_max: MON.recargaMax, dia_max: MON.diaMax, dia_operaciones: MON.diaOps,
                    mes_max: MON.mesMax, saldo_max: MON.saldoMax, transferencias_max: MON.pendientesMax, transferencia_dias: MON.pendienteDias },
        puntos: { pesos_por_punto: PESOS_POR_PUNTO, valor_punto: VALOR_PUNTO, niveles: NIVELES },
        compras: { piezas_por_producto: MAX_PIEZAS_POR_PRODUCTO, pedidos_sin_pagar: MAX_PEDIDOS_SIN_PAGAR,
                   plazo_spei_dias: METODOS_TIENDA.spei.dias, plazo_tienda_dias: METODOS_TIENDA.tienda.dias, plazo_paypal_min: METODOS_TIENDA.paypal.minutos },
    });
});
const MOTIVOS_ESTADO_MONEDERO = {
    revision: 'Revisión de movimientos inusuales', contracargo: 'Contracargo o desconocimiento de un cargo',
    fraude: 'Fraude comprobado', titular: 'A solicitud del titular', autoridad: 'Requerimiento de autoridad',
    terminos: 'Incumplimiento de los términos', aclaracion: 'Aclaración resuelta',
};
const MENSAJE_ESTADO_MONEDERO = {
    congelado: 'Tu monedero está en revisión temporal: tu saldo está seguro, pero mientras tanto no se puede recargar ni usar. Escríbenos desde Soporte si tienes dudas.',
    bloqueado: 'Tu monedero está bloqueado. Escríbenos desde Soporte para aclararlo.',
};
// Cuánto ha recargado el cliente (aplicado + en camino) en 24 h y en el mes.
async function usoRecargas(db, monederoId) {
    const r = await db.query(`
        SELECT COALESCE(SUM(monto) FILTER (WHERE fecha >= CURRENT_TIMESTAMP - INTERVAL '24 hours'), 0) AS dia,
               COUNT(*) FILTER (WHERE fecha >= CURRENT_TIMESTAMP - INTERVAL '24 hours')::int AS dia_ops,
               COALESCE(SUM(monto) FILTER (WHERE fecha >= date_trunc('month', CURRENT_DATE)), 0) AS mes,
               COALESCE(SUM(monto) FILTER (WHERE estado = 'pendiente'), 0) AS pendiente,
               COUNT(*) FILTER (WHERE estado = 'pendiente')::int AS pendientes
        FROM movimientos_monedero WHERE monedero_id = $1 AND tipo = 'recarga' AND estado IN ('aplicado','pendiente')`, [monederoId]);
    const u = r.rows[0];
    return { dia: Number(u.dia), dia_ops: u.dia_ops, mes: Number(u.mes), pendiente: Number(u.pendiente), pendientes: u.pendientes };
}
// Cuánto más puede recargar hoy sin pasar ningún límite.
function disponibleRecarga(m, u) {
    return Math.max(0, Math.min(MON.recargaMax, MON.diaMax - u.dia, MON.mesMax - u.mes, MON.saldoMax - Number(m.saldo) - u.pendiente));
}
// Qué límite decide el tope de la siguiente recarga (para explicárselo al cliente).
function motivoTope(m, u) {
    if (u.dia_ops >= MON.diaOps) return 'operaciones';
    const op = { por_recarga: MON.recargaMax, dia: MON.diaMax - u.dia, mes: MON.mesMax - u.mes, saldo: MON.saldoMax - Number(m.saldo) - u.pendiente };
    return Object.keys(op).reduce((a, k) => (op[k] < op[a] ? k : a), 'por_recarga');
}

app.get('/api/monedero', requireCliente, asyncRoute(async (req, res) => {
    const m = await monederoDe(pool, req.cliente.id);
    const [movs, uso] = await Promise.all([pool.query(
        `SELECT mm.id, mm.tipo, mm.monto, mm.saldo_resultante, mm.concepto, mm.metodo, mm.referencia, mm.estado, mm.fecha, p.numero_orden
         FROM movimientos_monedero mm LEFT JOIN pedidos p ON p.id = mm.pedido_id
         WHERE mm.monedero_id = $1 AND NOT (mm.tipo = 'ajuste' AND mm.estado <> 'aplicado')
         ORDER BY mm.fecha DESC, mm.id DESC LIMIT 100`, [m.id]), usoRecargas(pool, m.id)]);
    res.json({
        id: m.id, saldo: m.saldo, estado: m.estado, aviso_estado: MENSAJE_ESTADO_MONEDERO[m.estado] || null,
        saldo_pendiente: redondear(uso.pendiente), recarga_min: MON.recargaMin, recarga_max: MON.recargaMax,
        limites: { por_operacion: MON.recargaMax, por_dia: MON.diaMax, operaciones_dia: MON.diaOps, por_mes: MON.mesMax, saldo_maximo: MON.saldoMax },
        uso: { dia: uso.dia, mes: uso.mes, operaciones_dia: uso.dia_ops }, disponible_hoy: redondear(disponibleRecarga(m, uso)),
        // Tope de la siguiente recarga (0 si ya no puede) y qué límite lo pone.
        tope_recarga: uso.dia_ops >= MON.diaOps ? 0 : redondear(disponibleRecarga(m, uso)), motivo_tope: motivoTope(m, uso),
        movimientos: movs.rows,
        // Para volver a ver a dónde transferir una recarga que sigue pendiente
        transferencia: speiConfigurado() ? { ...datosTransferencia(null), dias: MON.pendienteDias } : null,
    });
}));
// Revisa si el cliente puede recargar ese monto (correo, estado y límites).
async function validarRecarga(client, clienteId, monto, metodo) {
    if (!(monto >= MON.recargaMin && monto <= MON.recargaMax)) throw new Error(`Cada recarga debe ser de ${formatoMXN(MON.recargaMin)} a ${formatoMXN(MON.recargaMax)}`);
    const verif = await client.query('SELECT correo_verificado FROM clientes WHERE id = $1', [clienteId]);
    if (verif.rows[0] && verif.rows[0].correo_verificado === false) throw new Error('Confirma tu correo antes de recargar tu monedero.');
    const m = await monederoDe(client, clienteId, { bloquear: true });
    if (m.estado !== 'activo') throw new Error(MENSAJE_ESTADO_MONEDERO[m.estado] || 'Tu monedero no está disponible. Contacta a soporte.');
    const uso = await usoRecargas(client, m.id);
    if (uso.dia_ops >= MON.diaOps) throw new Error(`Ya hiciste ${uso.dia_ops} recargas en las últimas 24 horas (máximo ${MON.diaOps}). Intenta mañana.`);
    if (metodo === 'transferencia' && uso.pendientes >= MON.pendientesMax) throw new Error(`Tienes ${uso.pendientes} transferencias esperando confirmación. Espera a que se acrediten antes de registrar otra.`);
    const disponible = disponibleRecarga(m, uso);
    if (monto > disponible) {
        throw new Error(disponible < MON.recargaMin
            ? 'Por ahora llegaste al límite de recargas o de saldo de tu monedero. Revisa los límites en "Mi monedero".'
            : `Por los límites del monedero hoy puedes recargar hasta ${formatoMXN(disponible)}.`);
    }
    return m;
}

app.post('/api/monedero/paypal/orden', limiteDinero, requireCliente, asyncRoute(async (req, res) => {
    if (!paypal.configurado()) return sinPayPal(res);
    const monto = redondear(req.body.monto);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await validarRecarga(client, req.cliente.id, monto, 'paypal');
        await client.query('ROLLBACK');   // solo se validó; el saldo sube al cobrar
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); client.release(); return res.status(400).json({ message: seg.mensajeSeguro(e) }); }
    client.release();
    try {
        const ref = `recarga-${req.cliente.id}-${Date.now()}`;
        const o = await paypal.crearOrden({ monto, referencia: ref, descripcion: 'Recarga de monedero Kozmok', requestId: `kz-${ref}` });
        await pool.query(`INSERT INTO pagos_paypal (orden_id, tipo, cliente_id, monto, moneda, modo, detalle) VALUES ($1,'recarga',$2,$3,$4,$5,$6)`,
            [o.id, req.cliente.id, monto, paypal.CFG.moneda, paypal.CFG.modo, JSON.stringify({ referencia: ref })]);
        res.json({ id: o.id });
    } catch (e) { errorPago(res, e); }
}));

app.post('/api/monedero/paypal/capturar', limiteDinero, requireCliente, asyncRoute(async (req, res) => {
    if (!paypal.configurado()) return sinPayPal(res);
    const ordenId = String(req.body.orden_id || '');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const pp = (await client.query(`SELECT * FROM pagos_paypal WHERE orden_id = $1 AND tipo = 'recarga' AND cliente_id = $2 FOR UPDATE`, [ordenId, req.cliente.id])).rows[0];
        if (!pp) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Recarga no encontrada' }); }
        if (pp.estado === 'capturada') { await client.query('ROLLBACK'); return res.json({ message: 'Esta recarga ya se había aplicado' }); }
        if (pp.estado !== 'creada') { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Esta recarga ya no está disponible. Inicia otra.' }); }
        // Se vuelven a revisar los límites justo antes de cobrar
        const m = await validarRecarga(client, req.cliente.id, Number(pp.monto), 'paypal');
        const cap = await paypal.capturarOrden(ordenId, { requestId: `kz-cap-${pp.id}` });
        const ref = (pp.detalle || {}).referencia;
        const coincide = cap.referencia === ref && cap.moneda === paypal.CFG.moneda && Math.abs(Number(cap.monto) - Number(pp.monto)) < 0.005;
        if (cap.estado !== 'COMPLETED' || !coincide) {
            if (cap.estado === 'COMPLETED') await paypal.reembolsar(cap.captura_id, { nota: 'Recarga no coincidió', requestId: `kz-ref-cap-${pp.id}` }).catch(() => {});
            // En revisión (PENDING) queda "pendiente": conciliarPayPalPendientes
            // la abona cuando PayPal la complete.
            const enRevision = cap.estado === 'PENDING' && coincide;
            await client.query(`UPDATE pagos_paypal SET captura_id = $2, estado = $4, detalle = detalle || $3 WHERE id = $1`,
                [pp.id, cap.captura_id, JSON.stringify({ estado: cap.estado, coincide }), enRevision ? 'pendiente' : 'fallida']);
            await client.query('COMMIT');
            return res.status(402).json({ message: cap.estado === 'PENDING' ? 'PayPal dejó el pago en revisión; la recarga se aplica al confirmarse.' : 'PayPal no aprobó el pago. No se hizo ningún cargo.' });
        }
        const mov = await abonarRecargaPayPal(client, m, pp, cap);
        await client.query('COMMIT');
        res.json({ message: `Recarga de ${formatoMXN(pp.monto)} aplicada`, saldo: m.saldo, movimiento: mov, modo: paypal.CFG.modo });
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        if (e.paypal || e.publico) return errorPago(res, e);
        res.status(400).json({ message: seg.mensajeSeguro(e) });
    } finally { client.release(); }
}));

app.post('/api/monedero/recargar', limiteDinero, requireCliente, asyncRoute(async (req, res) => {
    const monto = redondear(req.body.monto);
    // Con tarjeta o PayPal se recarga con los botones de PayPal
    // (/api/monedero/paypal/*); aquí solo queda la transferencia.
    if (['tarjeta', 'paypal'].includes(req.body.metodo)) return res.status(400).json({ message: 'Para recargar con tarjeta o PayPal usa el botón de PayPal.' });
    const metodo = req.body.metodo === 'transferencia' ? 'transferencia' : null;
    if (!metodo) return res.status(400).json({ message: 'Elige cómo quieres recargar' });
    if (!speiConfigurado()) return res.status(503).json({ message: 'La recarga por transferencia no está disponible por ahora.' });
    if (!(monto >= MON.recargaMin && monto <= MON.recargaMax)) {
        return res.status(400).json({ message: `Cada recarga debe ser de ${formatoMXN(MON.recargaMin)} a ${formatoMXN(MON.recargaMax)}` });
    }
    const verif = await pool.query('SELECT correo_verificado FROM clientes WHERE id = $1', [req.cliente.id]);
    if (verif.rows[0] && verif.rows[0].correo_verificado === false) {
        return res.status(403).json({ message: 'Confirma tu correo antes de recargar tu monedero.', codigo: 'correo_no_verificado' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const m = await monederoDe(client, req.cliente.id, { bloquear: true });
        if (m.estado !== 'activo') throw new Error(MENSAJE_ESTADO_MONEDERO[m.estado] || 'Tu monedero no está disponible. Contacta a soporte.');
        const uso = await usoRecargas(client, m.id);
        if (uso.dia_ops >= MON.diaOps) throw new Error(`Ya hiciste ${uso.dia_ops} recargas en las últimas 24 horas (máximo ${MON.diaOps}). Intenta mañana.`);
        if (metodo === 'transferencia' && uso.pendientes >= MON.pendientesMax) throw new Error(`Tienes ${uso.pendientes} transferencias esperando confirmación. Espera a que se acrediten antes de registrar otra.`);
        const disponible = disponibleRecarga(m, uso);
        if (monto > disponible) {
            throw new Error(disponible < MON.recargaMin
                ? 'Por ahora llegaste al límite de recargas o de saldo de tu monedero. Revisa los límites en "Mi monedero".'
                : `Por los límites del monedero hoy puedes recargar hasta ${formatoMXN(disponible)}.`);
        }
        const referencia = 'REC-' + String(Math.floor(Math.random() * 1e10)).padStart(10, '0');
        const etiqueta = { tarjeta: 'tarjeta', paypal: 'PayPal', transferencia: 'transferencia' }[metodo];
        let mov;
        if (metodo === 'transferencia') {
            // Queda pendiente: el saldo sube cuando el equipo confirma la transferencia.
            const r = await client.query(
                `INSERT INTO movimientos_monedero (monedero_id, tipo, monto, concepto, metodo, referencia, estado)
                 VALUES ($1,'recarga',$2,$3,'transferencia',$4,'pendiente') RETURNING *`,
                [m.id, monto, 'Recarga por transferencia', referencia]);
            mov = r.rows[0];
        } else {
            const detalle = metodo === 'tarjeta' && req.body.tarjeta ? ` ${String(req.body.tarjeta).slice(0, 40)}` : '';
            mov = await moverMonedero(client, m, { tipo: 'recarga', monto, concepto: `Recarga con ${etiqueta}${detalle}`, metodo, referencia });
        }
        await client.query('COMMIT');
        res.status(201).json({
            message: metodo === 'transferencia'
                ? `Recarga registrada. Transfiere ${formatoMXN(monto)} con la referencia ${referencia}; el saldo se acredita al confirmarse.`
                : `Recarga de ${formatoMXN(monto)} aplicada`,
            movimiento: mov, saldo: m.saldo, pendiente: metodo === 'transferencia',
            datos_transferencia: metodo === 'transferencia' ? datosTransferencia(referencia) : null,
        });
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        res.status(400).json({ message: seg.mensajeSeguro(e) });
    } finally { client.release(); }
}));

// ---------------------------------------------------------
// MONEDERO (administración)
//   GET  /admin/monederos                     saldos + resumen de uso
//   GET  /admin/monederos/:clienteId          monedero y movimientos de un cliente
//   POST /admin/monederos/:clienteId/ajuste   { monto (+/-), motivo }
//   PUT  /admin/monederos/:clienteId/estado   { estado: activo | bloqueado }
//   PUT  /admin/monederos/movimientos/:id     { accion: confirmar | rechazar } (recargas por transferencia)
// ---------------------------------------------------------
app.get('/api/admin/monederos', asyncRoute(async (req, res) => {
    const { busqueda } = req.query;
    const v = [];
    let where = '';
    if (busqueda) { v.push(`%${busqueda}%`); where = `WHERE c.nombre ILIKE $1 OR c.correo ILIKE $1`; }
    const [lista, resumen, pendientes, porMes] = await Promise.all([
        pool.query(`
            SELECT m.id, m.cliente_id, m.saldo, m.estado, m.fecha_actualizacion, c.nombre, c.correo,
                   (SELECT MAX(fecha) FROM movimientos_monedero x WHERE x.monedero_id = m.id) AS ultimo_movimiento,
                   (SELECT COALESCE(SUM(monto),0) FROM movimientos_monedero x WHERE x.monedero_id = m.id AND x.tipo = 'recarga' AND x.estado = 'aplicado') AS recargado,
                   (SELECT COALESCE(-SUM(monto),0) FROM movimientos_monedero x WHERE x.monedero_id = m.id AND x.tipo = 'compra') AS consumido
            FROM monederos m JOIN clientes c ON c.id = m.cliente_id ${where}
            ORDER BY m.saldo DESC, c.nombre ASC`, v),
        pool.query(`
            SELECT (SELECT COALESCE(SUM(saldo),0) FROM monederos) AS saldo_total,
                   (SELECT COUNT(*)::int FROM monederos WHERE saldo > 0) AS con_saldo,
                   COALESCE(SUM(monto) FILTER (WHERE tipo = 'recarga' AND estado = 'aplicado' AND fecha >= date_trunc('month', CURRENT_DATE)), 0) AS recargas_mes,
                   COALESCE(-SUM(monto) FILTER (WHERE tipo = 'compra' AND fecha >= date_trunc('month', CURRENT_DATE)), 0) AS consumos_mes,
                   COALESCE(SUM(monto) FILTER (WHERE tipo = 'reembolso' AND fecha >= date_trunc('month', CURRENT_DATE)), 0) AS reembolsos_mes,
                   COUNT(*) FILTER (WHERE estado = 'pendiente')::int AS recargas_pendientes
            FROM movimientos_monedero`),
        pool.query(`
            SELECT mm.*, c.nombre, c.correo, m.cliente_id, u.nombre AS solicitante FROM movimientos_monedero mm
            JOIN monederos m ON m.id = mm.monedero_id JOIN clientes c ON c.id = m.cliente_id
            LEFT JOIN usuarios u ON u.id = mm.usuario_id
            WHERE mm.estado = 'pendiente' ORDER BY mm.fecha ASC`),
        pool.query(`
            SELECT to_char(date_trunc('month', g), 'YYYY-MM') AS mes,
                   COALESCE(SUM(mm.monto) FILTER (WHERE mm.tipo = 'recarga' AND mm.estado = 'aplicado'), 0) AS recargas,
                   COALESCE(-SUM(mm.monto) FILTER (WHERE mm.tipo = 'compra'), 0) AS consumos
            FROM generate_series(date_trunc('month', CURRENT_DATE) - INTERVAL '5 months', date_trunc('month', CURRENT_DATE), INTERVAL '1 month') g
            LEFT JOIN movimientos_monedero mm ON date_trunc('month', mm.fecha) = g
            GROUP BY g ORDER BY g`),
    ]);
    res.json({ resumen: resumen.rows[0], pendientes: pendientes.rows, por_mes: porMes.rows, monederos: lista.rows });
}));
app.get('/api/admin/monederos/motivos', (req, res) => res.json({ motivos: MOTIVOS_ESTADO_MONEDERO, limites: MON }));
app.get('/api/admin/monederos/:clienteId', asyncRoute(async (req, res) => {
    const c = await pool.query('SELECT id, nombre, correo, telefono FROM clientes WHERE id = $1', [req.params.clienteId]);
    if (!c.rows.length) return res.status(404).json({ message: 'Cliente no encontrado' });
    const m = await monederoDe(pool, req.params.clienteId);
    const movs = await pool.query(
        `SELECT mm.*, p.numero_orden, u.nombre AS usuario_nombre, a.nombre AS aprobador_nombre FROM movimientos_monedero mm
         LEFT JOIN pedidos p ON p.id = mm.pedido_id LEFT JOIN usuarios u ON u.id = mm.usuario_id
         LEFT JOIN usuarios a ON a.id = mm.aprobado_por
         WHERE mm.monedero_id = $1 ORDER BY mm.fecha DESC, mm.id DESC`, [m.id]);
    res.json({ cliente: c.rows[0], ...m, movimientos: movs.rows });
}));
app.post('/api/admin/monederos/:clienteId/ajuste', asyncRoute(async (req, res) => {
    const monto = redondear(req.body.monto);
    const motivo = String(req.body.motivo || '').trim().slice(0, 180);
    if (!monto) return res.status(400).json({ message: 'Indica un monto distinto de cero (positivo abona, negativo descuenta)' });
    if (Math.abs(monto) > 50000) return res.status(400).json({ message: 'Un ajuste no puede pasar de $50,000' });
    if (motivo.length < 10) return res.status(400).json({ message: 'Explica el motivo del ajuste (al menos 10 caracteres; queda en la auditoría)' });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const c = (await client.query('SELECT id, nombre, correo FROM clientes WHERE id = $1', [req.params.clienteId])).rows[0];
        if (!c) throw new Error('Cliente no encontrado');
        // Nadie del equipo ajusta su propio monedero
        if (seg.normalizarCorreo(c.correo) === seg.normalizarCorreo(req.usuario.email || '')) {
            throw Object.assign(new Error('No puedes ajustar tu propio monedero'), { status: 403 });
        }
        const m = await monederoDe(client, req.params.clienteId, { bloquear: true });
        // Arriba del umbral se necesita la firma de otra persona: queda pendiente.
        if (Math.abs(monto) > MON.ajusteUmbral) {
            const mov = (await client.query(
                `INSERT INTO movimientos_monedero (monedero_id, tipo, monto, concepto, estado, usuario_id)
                 VALUES ($1,'ajuste',$2,$3,'pendiente',$4) RETURNING *`,
                [m.id, monto, `Ajuste: ${motivo}`, req.usuario.id])).rows[0];
            await auditar(client, req, { accion: 'monedero_ajuste_solicitado', entidad: 'monedero', entidad_id: c.id,
                antes: { saldo: m.saldo }, despues: { monto, movimiento: mov.id }, motivo });
            await client.query('COMMIT');
            return res.status(201).json({ message: `El ajuste de ${formatoMXN(monto)} pasa de ${formatoMXN(MON.ajusteUmbral)}: quedó pendiente hasta que otra persona lo apruebe.`, pendiente: true, movimiento: mov });
        }
        const antes = m.saldo;
        const mov = await moverMonedero(client, m, { tipo: 'ajuste', monto, concepto: `Ajuste: ${motivo}`, usuarioId: req.usuario.id });
        await auditar(client, req, { accion: 'monedero_ajuste', entidad: 'monedero', entidad_id: c.id, antes: { saldo: antes }, despues: { saldo: m.saldo, monto }, motivo });
        await client.query('COMMIT');
        res.status(201).json({ message: 'Ajuste aplicado', saldo: m.saldo, movimiento: mov });
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        res.status(e.status || 400).json({ message: seg.mensajeSeguro(e) });
    } finally { client.release(); }
}));
app.put('/api/admin/monederos/:clienteId/estado', asyncRoute(async (req, res) => {
    const estado = ['activo', 'congelado', 'bloqueado'].includes(req.body.estado) ? req.body.estado : null;
    const motivoClave = String(req.body.motivo || '');
    const detalle = String(req.body.detalle || '').trim().slice(0, 500);
    if (!estado) return res.status(400).json({ message: 'Estado no válido' });
    if (!MOTIVOS_ESTADO_MONEDERO[motivoClave]) return res.status(400).json({ message: 'Elige el motivo' });
    if (detalle.length < 10) return res.status(400).json({ message: 'Describe el caso (al menos 10 caracteres): folio de soporte, movimientos involucrados…' });
    const previo = await monederoDe(pool, req.params.clienteId);
    if (previo.estado === estado) return res.status(400).json({ message: `El monedero ya está ${estado}` });
    await pool.query(`UPDATE monederos SET estado = $1, motivo_estado = $2, detalle_estado = $3, fecha_estado = CURRENT_TIMESTAMP WHERE cliente_id = $4`,
        [estado, motivoClave, detalle, req.params.clienteId]);
    await auditar(pool, req, { accion: 'monedero_estado', entidad: 'monedero', entidad_id: req.params.clienteId,
        antes: { estado: previo.estado, saldo: previo.saldo }, despues: { estado, motivo: MOTIVOS_ESTADO_MONEDERO[motivoClave] }, motivo: detalle });
    res.json({ message: { activo: 'Monedero activado', congelado: 'Monedero congelado mientras se revisa', bloqueado: 'Monedero bloqueado' }[estado] });
}));
// Resolver una recarga por transferencia o un ajuste pendiente.
app.put('/api/admin/monederos/movimientos/:id', asyncRoute(async (req, res) => {
    const accion = req.body.accion === 'rechazar' ? 'rechazar' : 'confirmar';
    const comprobante = String(req.body.comprobante || '').trim().slice(0, 60);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const r = await client.query(`SELECT * FROM movimientos_monedero WHERE id = $1 AND estado = 'pendiente' FOR UPDATE`, [req.params.id]);
        if (!r.rows.length) throw new Error('El movimiento ya no está pendiente');
        const mov = r.rows[0];
        const esAjuste = mov.tipo === 'ajuste';
        // Segunda firma: quien pidió el ajuste no lo aprueba.
        if (esAjuste && Number(mov.usuario_id) === Number(req.usuario.id)) throw Object.assign(new Error('Otra persona debe aprobar tu propio ajuste'), { status: 403 });
        const m = (await client.query('SELECT * FROM monederos WHERE id = $1 FOR UPDATE', [mov.monedero_id])).rows[0];
        const cli = (await client.query('SELECT correo FROM clientes WHERE id = $1', [m.cliente_id])).rows[0];
        if (esAjuste && cli && seg.normalizarCorreo(cli.correo) === seg.normalizarCorreo(req.usuario.email || '')) throw Object.assign(new Error('No puedes aprobar ajustes de tu propio monedero'), { status: 403 });
        if (accion === 'rechazar') {
            await client.query(`UPDATE movimientos_monedero SET estado = 'cancelado', aprobado_por = $1 WHERE id = $2`, [req.usuario.id, mov.id]);
        } else {
            if (!esAjuste && comprobante.length < 4) throw new Error('Escribe el folio de la transferencia (aparece en el estado de cuenta)');
            const nuevo = redondear(Number(m.saldo) + Number(mov.monto));
            if (nuevo < 0) throw new Error(`El saldo no alcanza para este ajuste (saldo: ${formatoMXN(m.saldo)})`);
            await client.query('UPDATE monederos SET saldo = $1 WHERE id = $2', [nuevo, m.id]);
            await client.query(
                `UPDATE movimientos_monedero SET estado = 'aplicado', saldo_resultante = $1, aprobado_por = $2, comprobante = $3,
                     concepto = CASE WHEN tipo = 'recarga' THEN 'Recarga por transferencia (confirmada)' ELSE concepto END WHERE id = $4`,
                [nuevo, req.usuario.id, esAjuste ? null : comprobante, mov.id]);
        }
        await auditar(client, req, {
            accion: esAjuste ? (accion === 'rechazar' ? 'monedero_ajuste_rechazado' : 'monedero_ajuste_aprobado') : (accion === 'rechazar' ? 'recarga_cancelada' : 'recarga_confirmada'),
            entidad: 'monedero', entidad_id: m.cliente_id, antes: { saldo: Number(m.saldo), movimiento: mov.id, solicitado_por: mov.usuario_id },
            despues: { monto: Number(mov.monto), ...(accion === 'confirmar' ? { saldo: redondear(Number(m.saldo) + Number(mov.monto)) } : {}), ...(comprobante ? { comprobante } : {}) },
            motivo: mov.concepto });
        if (!esAjuste) await notificarCliente(client, m.cliente_id, accion === 'rechazar'
            ? { categoria: 'monedero', titulo: 'No pudimos acreditar tu recarga', cuerpo: `No encontramos la transferencia de ${precioTxt(mov.monto)}. Si ya la hiciste, escríbenos desde Soporte.`, url: '/monedero.html' }
            : { categoria: 'monedero', titulo: 'Tu recarga ya está en tu monedero', cuerpo: `Acreditamos ${precioTxt(mov.monto)}. Tu saldo es ${precioTxt(Number(m.saldo) + Number(mov.monto))}.`, url: '/monedero.html' });
        await client.query('COMMIT');
        res.json({ message: esAjuste
            ? (accion === 'rechazar' ? 'Ajuste rechazado' : 'Ajuste aprobado y aplicado')
            : (accion === 'rechazar' ? 'Recarga rechazada' : 'Recarga confirmada y saldo acreditado') });
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        if (e.code === '23505') return res.status(400).json({ message: 'Ese folio de transferencia ya se usó en otra recarga' });
        res.status(e.status || 400).json({ message: seg.mensajeSeguro(e) });
    } finally { client.release(); }
}));

// ---------------------------------------------------------
// 4.1.6 ATENCIÓN A CLIENTES (nombres del documento)
//   POST /atencion/ticket                 el cliente abre un ticket
//   GET  /atencion/tickets                los suyos (cliente) o todos (equipo)
//   GET  /atencion/ticket/{id}            ticket con su hilo y respuesta
//   PUT  /atencion/ticket/{id}/respuesta  el equipo responde (y puede cambiar el estado)
// ---------------------------------------------------------
app.post('/api/atencion/ticket', requireCliente, asyncRoute(async (req, res) => {
    const { asunto } = req.body;
    const mensaje = req.body.mensaje || req.body.descripcion;
    if (!asunto || !mensaje) return res.status(400).json({ message: 'Asunto y mensaje son requeridos' });
    const ticket = await crearTicket(req.cliente.id, { ...req.body, descripcion: mensaje });
    res.status(201).json({ message: 'Ticket creado', ticket });
}));
app.get('/api/atencion/tickets', requireSesion, asyncRoute(async (req, res) => {
    const esCliente = req.quien.tipo === 'cliente';
    if (!esCliente && !puedeVer(req.quien.rol, 'soporte')) return res.status(403).json({ message: 'Tu rol no tiene acceso a esta sección' });
    const r = await pool.query(
        `SELECT t.id, t.folio, t.cliente_id, c.nombre AS cliente_nombre, t.asunto, t.mensaje, t.estado, t.prioridad,
                t.fecha_creacion AS fecha, t.respuesta, t.fecha_respuesta, t.fecha_actualizacion
         FROM tickets t JOIN clientes c ON c.id = t.cliente_id
         ${esCliente ? 'WHERE t.cliente_id = $1' : ''} ORDER BY t.fecha_actualizacion DESC`,
        esCliente ? [req.quien.id] : []);
    res.json(r.rows);
}));
app.get('/api/atencion/ticket/:id', requireSesion, asyncRoute(async (req, res) => {
    const t = await pool.query(
        `SELECT ${req.quien.tipo === 'cliente' ? TICKET_PUBLICO : 't.*'}, t.fecha_creacion AS fecha, c.nombre AS cliente_nombre, c.correo AS cliente_correo
         FROM tickets t JOIN clientes c ON c.id = t.cliente_id WHERE t.id = $1`, [req.params.id]);
    if (!t.rows.length) return res.status(404).json({ message: 'Ticket no encontrado' });
    if (req.quien.tipo === 'cliente' && Number(t.rows[0].cliente_id) !== Number(req.quien.id)) return res.status(404).json({ message: 'Ticket no encontrado' });
    if (req.quien.tipo === 'usuario' && !puedeVer(req.quien.rol, 'soporte')) return res.status(403).json({ message: 'Tu rol no tiene acceso a esta sección' });
    const msgs = await pool.query(
        `SELECT m.*, u.nombre AS usuario_nombre FROM ticket_mensajes m LEFT JOIN usuarios u ON m.usuario_id = u.id
         WHERE m.ticket_id = $1 ORDER BY m.fecha ASC`, [req.params.id]);
    res.json({ ...t.rows[0], mensajes: msgs.rows });
}));
app.put('/api/atencion/ticket/:id/respuesta', requireInterno('soporte'), asyncRoute(async (req, res) => {
    const respuesta = String(req.body.respuesta || req.body.mensaje || '').trim();
    if (!respuesta) return res.status(400).json({ message: 'Escribe la respuesta' });
    if (Sensible.pideDatoSensible(respuesta)) return res.status(400).json({ message: MSG_DATO_SENSIBLE });
    const ok = await responderTicket(req.params.id, req.usuario.id, respuesta, req.body.estado);
    if (!ok) return res.status(404).json({ message: 'Ticket no encontrado' });
    const t = await pool.query('SELECT * FROM tickets WHERE id = $1', [req.params.id]);
    res.json({ message: 'Respuesta enviada', ticket: t.rows[0] });
}));

// ---------------------------------------------------------
// 4.3 REGISTRO Y AUTENTICACIÓN DE CLIENTES (nombres del documento)
//   POST /auth/registro   POST /auth/login (con "correo" = cliente; con "email" = equipo)
//   POST /auth/logout     GET /auth/perfil     PUT /auth/perfil
// ---------------------------------------------------------
// Cerrar sesión: la sesión se revoca en el servidor (aunque alguien haya
// copiado la cookie, ya no sirve) y se borra la cookie.
app.post('/api/auth/logout', asyncRoute(async (req, res) => {
    const tipos = req.body && ['cliente', 'usuario'].includes(req.body.tipo) ? [req.body.tipo] : ['cliente', 'usuario'];
    for (const tipo of tipos) {
        const token = seg.tokenDe(req, tipo);
        if (token) await pool.query(
            `UPDATE sesiones SET revocada = CURRENT_TIMESTAMP, motivo_revocacion = 'cerró sesión'
             WHERE token_hash = $1 AND revocada IS NULL`, [seg.sha256(token)]);
        seg.borrarCookie(req, res, seg.COOKIE[tipo]);
    }
    res.json({ success: true, message: 'Sesión cerrada' });
}));

// Estado de la sesión de la tienda sin dar 401: lo usa la barra de
// navegación para limpiar los datos del navegador si la sesión venció.
// "Dejar de recibir estos correos" (enlace al pie del boletín y los avisos).
// GET solo muestra la confirmación: los lectores de correo abren enlaces
// por su cuenta y no deben dar de baja a nadie sin que lo pida.
function paginaBaja(titulo, cuerpo) {
    return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escH(titulo)} · Kozmok</title><link rel="icon" type="image/svg+xml" href="/img/kzk.svg"><link rel="stylesheet" href="/css/style.css"></head>
<body><div class="auth-wrap" style="padding-top:60px"><div class="page-hero"><h1>${escH(titulo)}</h1></div>
<div class="card">${cuerpo}</div></div><script src="/js/theme.js"></script></body></html>`;
}
app.get('/baja', asyncRoute(async (req, res) => {
    const t = String(req.query.t || '');
    const tipo = PREF_TEXTO[req.query.tipo] ? String(req.query.tipo) : 'todo';
    const r = /^[a-f0-9]{32}$/.test(t) ? await pool.query('SELECT correo FROM clientes WHERE token_baja = $1', [t]) : { rows: [] };
    if (!r.rows[0]) return res.status(404).send(paginaBaja('Enlace no válido', '<p>Este enlace no es válido. Puedes cambiar qué correos recibes desde <a href="/preferencias.html">Mi cuenta → Preferencias</a>.</p>'));
    res.send(paginaBaja('Dejar de recibir correos', `
        <p style="margin-top:0">¿Quieres que <strong>${escH(r.rows[0].correo)}</strong> deje de recibir ${escH(PREF_TEXTO[tipo])}?</p>
        <form method="POST" action="/baja">
            <input type="hidden" name="t" value="${escH(t)}"><input type="hidden" name="tipo" value="${escH(tipo)}">
            <button class="btn btn-primary" style="width:100%" type="submit">Sí, ya no los quiero</button>
        </form>
        ${tipo !== 'todo' ? `<form method="POST" action="/baja" style="margin-top:10px"><input type="hidden" name="t" value="${escH(t)}"><input type="hidden" name="tipo" value="todo">
            <button class="btn btn-outline" style="width:100%" type="submit">Darme de baja de todos los correos de promociones y avisos</button></form>` : ''}
        <p style="margin-bottom:0;font-size:.85rem;color:var(--text-muted)">Los correos de tu cuenta (código de verificación y contraseña) siempre te llegan.</p>`));
}));
app.post('/baja', express.urlencoded({ extended: false, limit: '2kb' }), asyncRoute(async (req, res) => {
    const t = String((req.body || {}).t || '');
    const tipo = PREF_TEXTO[(req.body || {}).tipo] ? String(req.body.tipo) : 'todo';
    if (!/^[a-f0-9]{32}$/.test(t)) return res.status(400).send(paginaBaja('Enlace no válido', '<p>Este enlace no es válido.</p>'));
    const apagar = tipo === 'todo'
        ? { boletin: false, ofertas: false, stock_favoritos: false, estado_pedidos: false }
        : { [tipo]: false };
    const r = await pool.query(
        `UPDATE clientes SET preferencias = COALESCE(preferencias, '{}'::jsonb) || $2::jsonb WHERE token_baja = $1 RETURNING correo`,
        [t, JSON.stringify(apagar)]);
    if (!r.rows[0]) return res.status(404).send(paginaBaja('Enlace no válido', '<p>Este enlace no es válido.</p>'));
    res.send(paginaBaja('Listo', `<p style="margin-top:0">${escH(r.rows[0].correo)} ya no recibirá ${escH(PREF_TEXTO[tipo])}.</p>
        <p>Si cambias de opinión, actívalos en <a href="/preferencias.html">Mi cuenta → Preferencias</a>.</p>
        <a class="btn btn-outline" style="width:100%" href="/index.html">Volver a la tienda</a>`));
}));

app.get('/api/auth/estado', asyncRoute(async (req, res) => {
    const id = await clienteDeSesion(req);
    if (!id) return res.json({ cliente: null });
    const r = await pool.query(`SELECT ${CAMPOS_CLIENTE} FROM clientes WHERE id = $1 AND estado_cliente = 'activo'`, [id]);
    res.json({ cliente: r.rows[0] || null });
}));

// Recuperar contraseña: siempre responde lo mismo (no revela si el correo
// existe). Si existe, "envía" un enlace de un solo uso que vence en 30 min.
// Enlaces de recuperación que puede recibir una misma cuenta por hora.
const RECUPERACION_MAX_HORA = Math.max(1, Number(process.env.RECUPERACION_MAX_POR_HORA) || 10);
app.post('/api/auth/recuperar', limiteAuth, captchaMw, asyncRoute(async (req, res) => {
    const correo = seg.normalizarCorreo(req.body.correo);
    const generico = { message: 'Si el correo está registrado, te enviamos un enlace para restablecer tu contraseña. Revisa tu bandeja.' };
    if (!seg.correoValido(correo)) return res.status(400).json({ message: 'Escribe un correo válido' });
    const c = await pool.query(`SELECT id, nombre, correo FROM clientes WHERE LOWER(correo) = $1 AND estado_cliente = 'activo'`, [correo]);
    if (!c.rows[0]) { await seg.registrarEvento(req, { tipo: 'recuperacion', severidad: 'baja', detalle: `Recuperación pedida para un correo no registrado: ${correo}` }); return res.json(generico); }
    const recientes = await pool.query(`SELECT COUNT(*)::int AS n FROM recuperaciones WHERE cliente_id = $1 AND fecha > CURRENT_TIMESTAMP - INTERVAL '1 hour'`, [c.rows[0].id]);
    if (recientes.rows[0].n >= RECUPERACION_MAX_HORA) {
        // Máximo RECUPERACION_MAX_HORA enlaces por hora por cuenta (contra abuso). Al cliente se le
        // responde lo mismo de siempre; en el panel queda registrado por qué
        // no salió el correo.
        await seg.registrarEvento(req, { tipo: 'recuperacion', severidad: 'info', cliente_id: c.rows[0].id,
            detalle: `No se mandó el enlace de recuperación a ${c.rows[0].correo}: ya se pidieron ${RECUPERACION_MAX_HORA} en la última hora` });
        return res.json(generico);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    await pool.query(`INSERT INTO recuperaciones (cliente_id, token_hash, expira, ip) VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '30 minutes', $3)`,
        [c.rows[0].id, seg.sha256(token), seg.ipDe(req)]);
    const enlace = `${urlPublica(req)}/restablecer.html?token=${token}`;
    await enviarCorreo(pool, {
        para: c.rows[0].correo, tipo: 'recuperacion', cliente_id: c.rows[0].id,
        asunto: 'Restablece tu contraseña de Kozmok',
        cuerpo: `Hola ${c.rows[0].nombre}:\n\nRecibimos una solicitud para restablecer tu contraseña. Abre este enlace (vence en 30 minutos y solo sirve una vez):\n${enlace}\n\nSi no fuiste tú, ignora este correo: tu contraseña no cambia.`,
        boton: { texto: 'Crear nueva contraseña', url: enlace },
    });
    res.json(generico);
}));

// ---------------------------------------------------------
// Recuperar contraseña del equipo (login del panel). Igual que en la tienda:
// siempre responde lo mismo (no revela si el correo existe), el enlace dura
// 30 minutos y sirve una vez. Después del cambio se sigue pidiendo el
// código de dos pasos al entrar.
// ---------------------------------------------------------
app.post('/api/auth/recuperar-usuario', limiteAuth, captchaMw, asyncRoute(async (req, res) => {
    const correo = seg.normalizarCorreo(req.body.correo || req.body.email);
    const generico = { message: 'Si el correo pertenece a una cuenta activa del panel, te enviamos un enlace para crear una contraseña nueva. Revisa tu bandeja (y spam).' };
    if (!seg.correoValido(correo)) return res.status(400).json({ message: 'Escribe un correo válido' });
    const u = (await pool.query('SELECT id, nombre, email FROM usuarios WHERE LOWER(email) = $1 AND activo', [correo])).rows[0];
    if (!u) {
        await seg.registrarEvento(req, { tipo: 'recuperacion', severidad: 'baja', detalle: `Recuperación del panel pedida para un correo sin cuenta activa: ${correo}` });
        return res.json(generico);
    }
    const recientes = await pool.query(`SELECT COUNT(*)::int AS n FROM recuperaciones_usuario WHERE usuario_id = $1 AND creado > CURRENT_TIMESTAMP - INTERVAL '1 hour'`, [u.id]);
    if (recientes.rows[0].n >= RECUPERACION_MAX_HORA) {
        await seg.registrarEvento(req, { tipo: 'recuperacion', severidad: 'baja', usuario_id: u.id,
            detalle: `No se mandó el enlace de recuperación del panel a ${u.email}: ya se pidieron ${RECUPERACION_MAX_HORA} en la última hora` });
        return res.json(generico);
    }
    await pool.query('UPDATE recuperaciones_usuario SET usado = CURRENT_TIMESTAMP WHERE usuario_id = $1 AND usado IS NULL', [u.id]);
    const token = crypto.randomBytes(32).toString('base64url');
    await pool.query(`INSERT INTO recuperaciones_usuario (usuario_id, token_hash, expira, ip) VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '30 minutes', $3)`,
        [u.id, seg.sha256(token), seg.ipDe(req)]);
    const enlace = `${urlPublica(req)}${panel.url('/admin/restablecer.html')}?token=${token}`;
    await enviarCorreo(pool, {
        para: u.email, tipo: 'recuperacion',
        asunto: 'Restablece tu contraseña del panel de Kozmok',
        cuerpo: `Hola ${u.nombre}:\n\nRecibimos una solicitud para restablecer tu contraseña del panel. Abre este enlace (vence en 30 minutos y solo sirve una vez):\n${enlace}\n\nSi no fuiste tú, ignora este correo: tu contraseña no cambia. Si te llegan varios sin pedirlos, avisa a un administrador.`,
        boton: { texto: 'Crear nueva contraseña', url: enlace },
    });
    await seg.registrarEvento(req, { tipo: 'recuperacion', severidad: 'info', usuario_id: u.id, detalle: `Se mandó enlace de recuperación del panel a ${u.email}` });
    res.json(generico);
}));
async function recuperacionUsuarioDeToken(token) {
    if (!/^[A-Za-z0-9_-]{30,60}$/.test(String(token || ''))) return null;
    const r = await pool.query(
        `SELECT r.id, r.usuario_id, u.nombre, u.email FROM recuperaciones_usuario r JOIN usuarios u ON u.id = r.usuario_id
         WHERE r.token_hash = $1 AND r.usado IS NULL AND r.expira > CURRENT_TIMESTAMP AND u.activo`, [seg.sha256(String(token))]);
    return r.rows[0] || null;
}
app.get('/api/auth/restablecer-usuario', limiteAuth, asyncRoute(async (req, res) => {
    const r = await recuperacionUsuarioDeToken(req.query.token);
    if (!r) return res.status(400).json({ message: 'El enlace ya venció o ya se usó. Pide uno nuevo.' });
    res.json({ nombre: r.nombre, correo: r.email });
}));
app.post('/api/auth/restablecer-usuario', limiteAuth, asyncRoute(async (req, res) => {
    const r = await recuperacionUsuarioDeToken(req.body.token);
    if (!r) {
        await seg.registrarEvento(req, { tipo: 'recuperacion', severidad: 'media', detalle: 'Se usó un enlace de recuperación del panel inválido, vencido o ya usado' });
        return res.status(400).json({ message: 'El enlace ya venció o ya se usó. Pide uno nuevo.' });
    }
    const nueva = String(req.body.nueva || req.body.password || '');
    const err = seg.validarPassword(nueva, { correo: r.email, nombre: r.nombre });
    if (err) return res.status(400).json({ message: err });
    await pool.query('UPDATE usuarios SET password_hash = $1, cambiar_password = FALSE, password_debil = FALSE WHERE id = $2', [await seg.hashPassword(nueva), r.usuario_id]);
    await pool.query('UPDATE recuperaciones_usuario SET usado = CURRENT_TIMESTAMP WHERE usuario_id = $1 AND usado IS NULL', [r.usuario_id]);
    const cerradas = await seg.revocarSesionesDe('usuario', r.usuario_id, 'contraseña restablecida');
    await pool.query(`UPDATE bloqueos SET levantado = CURRENT_TIMESTAMP WHERE tipo = 'cuenta' AND valor = $1 AND levantado IS NULL`, [`usuario:${seg.normalizarCorreo(r.email)}`]);
    await seg.registrarEvento(req, { tipo: 'cambio_password', severidad: 'baja', usuario_id: r.usuario_id, detalle: `Contraseña del panel restablecida por enlace; ${cerradas} sesión(es) cerradas` });
    await enviarCorreo(pool, { para: r.email, tipo: 'seguridad', asunto: 'Tu contraseña del panel cambió',
        cuerpo: `Hola ${r.nombre}:\n\nTu contraseña del panel de Kozmok se restableció y cerramos tus sesiones abiertas. Si no fuiste tú, avisa de inmediato a un administrador.` });
    res.json({ message: 'Contraseña actualizada. Entra al panel con tu nueva contraseña.' });
}));

// Activación de cuentas del equipo (enlace del correo "Activa tu cuenta").
async function activacionDeToken(token) {
    if (!/^[A-Za-z0-9_-]{30,60}$/.test(String(token || ''))) return null;
    const r = await pool.query(
        `SELECT a.id, a.usuario_id, u.nombre, u.email, u.rol, u.activo FROM activaciones_usuario a JOIN usuarios u ON u.id = a.usuario_id
         WHERE a.token_hash = $1 AND a.usado IS NULL AND a.expira > CURRENT_TIMESTAMP`, [seg.sha256(String(token))]);
    return r.rows[0] || null;
}
app.get('/api/auth/activar-usuario', limiteAuth, asyncRoute(async (req, res) => {
    const a = await activacionDeToken(req.query.token);
    if (!a) return res.status(400).json({ message: 'El enlace ya venció o ya se usó. Pide a un administrador que te mande uno nuevo.' });
    res.json({ nombre: a.nombre, correo: a.email, rol: (ROLES_INTERNOS[a.rol] || {}).nombre || a.rol });
}));
app.post('/api/auth/activar-usuario', limiteAuth, asyncRoute(async (req, res) => {
    const a = await activacionDeToken(req.body.token);
    if (!a) {
        await seg.registrarEvento(req, { tipo: 'cuenta_equipo', severidad: 'media', detalle: 'Se usó un enlace de activación inválido, vencido o ya usado' });
        return res.status(400).json({ message: 'El enlace ya venció o ya se usó. Pide a un administrador que te mande uno nuevo.' });
    }
    const nueva = String(req.body.nueva || req.body.password || '');
    const err = seg.validarPassword(nueva, { correo: a.email, nombre: a.nombre });
    if (err) return res.status(400).json({ message: err });
    await pool.query(
        `UPDATE usuarios SET password_hash = $1, activo = TRUE, cambiar_password = FALSE, password_debil = FALSE WHERE id = $2`,
        [await seg.hashPassword(nueva), a.usuario_id]);
    await pool.query('UPDATE activaciones_usuario SET usado = CURRENT_TIMESTAMP WHERE usuario_id = $1 AND usado IS NULL', [a.usuario_id]);
    await seg.revocarSesionesDe('usuario', a.usuario_id, 'cuenta activada con contraseña nueva');
    await pool.query(`UPDATE bloqueos SET levantado = CURRENT_TIMESTAMP WHERE tipo = 'cuenta' AND valor = $1 AND levantado IS NULL`, [`usuario:${seg.normalizarCorreo(a.email)}`]);
    await seg.registrarEvento(req, { tipo: 'cuenta_equipo', severidad: 'info', usuario_id: a.usuario_id, detalle: `${a.nombre} activó su cuenta del panel y creó su contraseña` });
    res.json({ message: 'Tu cuenta quedó activa. Ya puedes entrar al panel con tu correo y tu nueva contraseña.' });
}));

app.post('/api/auth/restablecer', limiteAuth, asyncRoute(async (req, res) => {
    const token = String(req.body.token || '');
    const nueva = String(req.body.nueva || req.body.password || '');
    if (!/^[A-Za-z0-9_-]{30,60}$/.test(token)) return res.status(400).json({ message: 'El enlace no es válido' });
    const r = await pool.query(
        `SELECT r.id, r.cliente_id, c.correo, c.nombre FROM recuperaciones r JOIN clientes c ON c.id = r.cliente_id
         WHERE r.token_hash = $1 AND r.usado IS NULL AND r.expira > CURRENT_TIMESTAMP`, [seg.sha256(token)]);
    const rec = r.rows[0];
    if (!rec) {
        await seg.registrarEvento(req, { tipo: 'recuperacion', severidad: 'media', detalle: 'Se usó un enlace de recuperación inválido, vencido o ya usado' });
        return res.status(400).json({ message: 'El enlace ya venció o ya se usó. Pide uno nuevo.' });
    }
    const err = seg.validarPassword(nueva, { correo: rec.correo, nombre: rec.nombre });
    if (err) return res.status(400).json({ message: err });
    // Abrir el enlace del correo también demuestra que el correo es suyo.
    await pool.query('UPDATE clientes SET password = $1, password_debil = FALSE, correo_verificado = TRUE, verificacion_hash = NULL WHERE id = $2', [await seg.hashPassword(nueva), rec.cliente_id]);
    await pool.query('UPDATE recuperaciones SET usado = CURRENT_TIMESTAMP WHERE cliente_id = $1 AND usado IS NULL', [rec.cliente_id]);
    const cerradas = await seg.revocarSesionesDe('cliente', rec.cliente_id, 'contraseña restablecida');
    await pool.query(`UPDATE bloqueos SET levantado = CURRENT_TIMESTAMP WHERE tipo = 'cuenta' AND valor = $1 AND levantado IS NULL`, [`cliente:${seg.normalizarCorreo(rec.correo)}`]);
    await seg.registrarEvento(req, { tipo: 'cambio_password', severidad: 'info', cliente_id: rec.cliente_id, detalle: `Contraseña restablecida por enlace; ${cerradas} sesión(es) cerradas` });
    await enviarCorreo(pool, { para: rec.correo, tipo: 'seguridad', cliente_id: rec.cliente_id, asunto: 'Tu contraseña cambió',
        cuerpo: `Hola ${rec.nombre}:\n\nTu contraseña se restableció y cerramos tus sesiones abiertas. Si no fuiste tú, contáctanos de inmediato.` });
    res.json({ message: 'Contraseña actualizada. Inicia sesión con tu nueva contraseña.' });
}));

// Sesiones abiertas del cliente (pantalla Seguridad de su cuenta).
app.get('/api/auth/sesiones', requireCliente, asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT id, ip, user_agent, creada, ultimo_uso, expira FROM sesiones
         WHERE cliente_id = $1 AND revocada IS NULL AND expira > CURRENT_TIMESTAMP ORDER BY ultimo_uso DESC`, [req.cliente.id]);
    res.json(r.rows.map((s) => ({ ...s, actual: s.id === req.sesion.id })));
}));
app.delete('/api/auth/sesiones/:id', requireCliente, asyncRoute(async (req, res) => {
    const r = await pool.query(
        `UPDATE sesiones SET revocada = CURRENT_TIMESTAMP, motivo_revocacion = 'cerrada por el cliente'
         WHERE id = $1 AND cliente_id = $2 AND revocada IS NULL RETURNING id`, [req.params.id, req.cliente.id]);
    if (!r.rows[0]) return res.status(404).json({ message: 'Sesión no encontrada' });
    res.json({ message: 'Sesión cerrada' });
}));
app.post('/api/auth/sesiones/cerrar-otras', requireCliente, asyncRoute(async (req, res) => {
    const n = await seg.revocarSesionesDe('cliente', req.cliente.id, 'cerrada por el cliente', req.sesion.id);
    res.json({ message: n ? `Se cerraron ${n} sesión(es) en otros dispositivos` : 'No había otras sesiones abiertas' });
}));
// Últimos inicios de sesión (buenos y fallidos) para que el cliente
// note si alguien está intentando entrar a su cuenta.
app.get('/api/auth/actividad', requireCliente, asyncRoute(async (req, res) => {
    const r = await pool.query(
        `SELECT fecha, ip, user_agent, exito, motivo FROM intentos_login
         WHERE tipo = 'cliente' AND correo = LOWER($1) ORDER BY fecha DESC LIMIT 15`, [req.cliente.correo]);
    res.json(r.rows);
}));

const CAMPOS_PERFIL = 'id, nombre, correo, telefono, empresa, direccion, ciudad, estado, codigo_postal, estado_cliente, etapa_crm, puntos, codigo_socio, fecha_registro, ultimo_login';
app.get('/api/auth/perfil', requireCliente, asyncRoute(async (req, res) => {
    const r = await pool.query(`SELECT ${CAMPOS_PERFIL} FROM clientes WHERE id = $1`, [req.cliente.id]);
    const m = await monederoDe(pool, req.cliente.id);
    res.json({ ...r.rows[0], monedero: { saldo: m.saldo, estado: m.estado } });
}));
app.put('/api/auth/perfil', requireCliente, asyncRoute(async (req, res) => {
    const b = req.body;
    const nombre = b.nombre !== undefined ? String(b.nombre).trim() : undefined;
    if (nombre !== undefined && !seg.nombreValido(nombre)) return res.status(400).json({ message: 'Escribe tu nombre solo con letras (2 a 150 caracteres)' });
    if (!seg.telefonoValido(b.telefono)) return res.status(400).json({ message: 'El teléfono no es válido' });
    const r = await pool.query(
        `UPDATE clientes SET
            nombre = COALESCE($1, nombre), telefono = COALESCE($2, telefono), empresa = COALESCE($3, empresa),
            direccion = COALESCE($4, direccion), ciudad = COALESCE($5, ciudad), estado = COALESCE($6, estado),
            codigo_postal = COALESCE($7, codigo_postal)
         WHERE id = $8 RETURNING ${CAMPOS_PERFIL}`,
        [nombre || null, b.telefono ?? null, b.empresa ?? null, b.direccion ?? null, b.ciudad ?? null, b.estado ?? null, b.codigo_postal ?? null, req.cliente.id]);
    res.json({ message: 'Perfil actualizado', cliente: r.rows[0] });
}));

// Bases cargadas con una versión anterior de database.sql: agrega lo que
// falte sin tener que recargar todo (y sin tocar lo que ya existe).
async function migrarEsquema() {
    // Etapa 5 (seguridad): sesiones, intentos, bloqueos, bitácora,
    // recuperación de contraseña y correos.
    await pool.query(`CREATE TABLE IF NOT EXISTS sesiones (
    id                SERIAL PRIMARY KEY,
    token_hash        CHAR(64) UNIQUE NOT NULL,
    tipo              VARCHAR(10) NOT NULL CHECK (tipo IN ('cliente','usuario')),
    cliente_id        INTEGER REFERENCES clientes(id) ON DELETE CASCADE,
    usuario_id        INTEGER REFERENCES usuarios(id) ON DELETE CASCADE,
    ip                VARCHAR(64),
    user_agent        VARCHAR(300),
    huella            CHAR(64),
    creada            TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    ultimo_uso        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    expira            TIMESTAMP NOT NULL,
    revocada          TIMESTAMP,
    motivo_revocacion VARCHAR(80),
    CONSTRAINT sesiones_dueno_check CHECK (
        (tipo = 'cliente' AND cliente_id IS NOT NULL AND usuario_id IS NULL) OR
        (tipo = 'usuario' AND usuario_id IS NOT NULL AND cliente_id IS NULL))
)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_sesiones_cliente ON sesiones(cliente_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_sesiones_usuario ON sesiones(usuario_id)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS intentos_login (
    id          SERIAL PRIMARY KEY,
    tipo        VARCHAR(10) NOT NULL CHECK (tipo IN ('cliente','usuario')),
    correo      VARCHAR(150),
    ip          VARCHAR(64),
    user_agent  VARCHAR(300),
    exito       BOOLEAN NOT NULL,
    motivo      VARCHAR(60),
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_intentos_correo ON intentos_login(tipo, correo, fecha DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_intentos_ip     ON intentos_login(ip, fecha DESC)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS bloqueos (
    id             SERIAL PRIMARY KEY,
    tipo           VARCHAR(10) NOT NULL CHECK (tipo IN ('ip','cuenta')),
    valor          VARCHAR(170) NOT NULL,      
    motivo         VARCHAR(200),
    hasta          TIMESTAMP NOT NULL,
    creado         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    levantado      TIMESTAMP,
    levantado_por  INTEGER REFERENCES usuarios(id) ON DELETE SET NULL
)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_bloqueos_valor ON bloqueos(tipo, valor, hasta)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS eventos_seguridad (
    id          SERIAL PRIMARY KEY,
    tipo        VARCHAR(30) NOT NULL,          
    severidad   VARCHAR(8) NOT NULL DEFAULT 'media' CHECK (severidad IN ('info','baja','media','alta')),
    ip          VARCHAR(64),
    user_agent  VARCHAR(300),
    metodo      VARCHAR(8),
    ruta        VARCHAR(200),
    detalle     VARCHAR(500),
    cliente_id  INTEGER REFERENCES clientes(id) ON DELETE SET NULL,
    usuario_id  INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_eventos_fecha ON eventos_seguridad(fecha DESC)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS recuperaciones (
    id          SERIAL PRIMARY KEY,
    cliente_id  INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    token_hash  CHAR(64) UNIQUE NOT NULL,
    expira      TIMESTAMP NOT NULL,
    usado       TIMESTAMP,
    ip          VARCHAR(64),
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS correos_salida (
    id          SERIAL PRIMARY KEY,
    para        VARCHAR(150) NOT NULL,
    asunto      VARCHAR(200) NOT NULL,
    cuerpo      TEXT NOT NULL,
    tipo        VARCHAR(20) NOT NULL DEFAULT 'general',
    cliente_id  INTEGER REFERENCES clientes(id) ON DELETE SET NULL,
    pedido_id   INTEGER REFERENCES pedidos(id) ON DELETE SET NULL,
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)`);
    // Contraseñas que no cumplen la política actual (se detecta al entrar).
    await pool.query('ALTER TABLE clientes ADD COLUMN IF NOT EXISTS password_debil BOOLEAN NOT NULL DEFAULT FALSE');
    await pool.query('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS password_debil BOOLEAN NOT NULL DEFAULT FALSE');
    // Verificación de correo. Las cuentas que ya existían quedan verificadas.
    await pool.query('ALTER TABLE clientes ADD COLUMN IF NOT EXISTS correo_verificado BOOLEAN NOT NULL DEFAULT TRUE');
    await pool.query('ALTER TABLE clientes ADD COLUMN IF NOT EXISTS verificacion_hash VARCHAR(64)');
    await pool.query('ALTER TABLE clientes ADD COLUMN IF NOT EXISTS verificacion_expira TIMESTAMP');
    await pool.query('ALTER TABLE clientes ADD COLUMN IF NOT EXISTS verificacion_intentos INTEGER NOT NULL DEFAULT 0');
    await pool.query('ALTER TABLE clientes ADD COLUMN IF NOT EXISTS verificacion_enviada TIMESTAMP');
    // Avisos por correo (boletín, favoritos y pedidos). Lo que ya existía
    // queda como "ya avisado" para no mandar correos viejos de golpe.
    await pool.query(`ALTER TABLE clientes ADD COLUMN IF NOT EXISTS token_baja VARCHAR(40) DEFAULT md5(random()::text || clock_timestamp()::text)`);
    await pool.query(`UPDATE clientes SET token_baja = md5(random()::text || clock_timestamp()::text || id) WHERE token_baja IS NULL`);
    const yaHabia = await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'pedidos' AND column_name = 'estado_notificado'`);
    await pool.query('ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS estado_notificado VARCHAR(20)');
    // Material / construcción de cada producto (ids de public/js/materiales.js).
    // La primera vez se llenan los productos de ejemplo; después se edita en el panel.
    const sinMateriales = (await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'productos' AND column_name = 'materiales'`)).rowCount === 0;
    if (sinMateriales) {
        await pool.query(`ALTER TABLE productos ADD COLUMN materiales TEXT[] NOT NULL DEFAULT '{}'`);
        for (const [nombre, mats] of Object.entries(Materiales.INICIALES)) {
            await pool.query('UPDATE productos SET materiales = $2 WHERE nombre = $1', [nombre, mats]);
        }
    }
    // Peso y medidas de la caja de cada producto (cotizar el envío con la
    // paquetería). Los que no tienen dato toman el típico de su categoría.
    for (const k of ['peso_kg NUMERIC(6,2)', 'largo_cm NUMERIC(6,1)', 'ancho_cm NUMERIC(6,1)', 'alto_cm NUMERIC(6,1)']) {
        await pool.query(`ALTER TABLE productos ADD COLUMN IF NOT EXISTS ${k}`);
    }
    {
        const sin = await pool.query(`SELECT p.id, c.nombre AS categoria, p.tipo_componente FROM productos p
                                      LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.peso_kg IS NULL`);
        for (const x of sin.rows) {
            const e = empaqueTipico(x.categoria, x.tipo_componente);
            await pool.query('UPDATE productos SET peso_kg = $2, largo_cm = COALESCE(largo_cm, $3), ancho_cm = COALESCE(ancho_cm, $4), alto_cm = COALESCE(alto_cm, $5) WHERE id = $1',
                [x.id, e.peso, e.largo, e.ancho, e.alto]);
        }
        if (sin.rows.length) console.log(`Envíos: ${sin.rows.length} producto(s) sin peso tomaron el típico de su categoría (se cambia en Productos).`);
    }
    // Direcciones con número y colonia aparte (los pide la paquetería). Las de
    // antes tenían todo en "calle": se separan las que se entienden solas; a
    // las demás el cliente les completa lo que falte al comprar.
    await pool.query('ALTER TABLE direcciones ADD COLUMN IF NOT EXISTS numero VARCHAR(20)');
    await pool.query('ALTER TABLE direcciones ADD COLUMN IF NOT EXISTS colonia VARCHAR(100)');
    for (const d of (await pool.query('SELECT * FROM direcciones WHERE numero IS NULL AND colonia IS NULL')).rows) {
        const [primera, ...resto] = String(d.calle).split(',').map((t) => t.trim()).filter(Boolean);
        const x = separarCalle(primera);
        if (!x.numero) continue;
        const igual = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
        const colonia = resto.filter((t) => !/^(c\.?\s?p\.?\s*)?\d{5}$/i.test(t) && !igual(t, d.ciudad) && !igual(t, d.estado)).join(', ').replace(/^col(?:onia\b|\.)\s*/i, '');
        const numero = [x.numero, x.interior.replace(/^Interior/, 'int.')].filter(Boolean).join(' ');
        if (numero.length > 20 || colonia.length > 100) continue;
        await pool.query('UPDATE direcciones SET calle = $2, numero = $3, colonia = $4 WHERE id = $1', [d.id, x.calle, numero, colonia || null]);
    }
    // Lo que el cliente eligió para el envío en el carrito.
    for (const k of ['envio_carrier VARCHAR(40)', 'envio_servicio VARCHAR(60)', 'envio_servicio_nombre VARCHAR(120)',
                     'envio_entrega VARCHAR(80)', 'envio_sucursal BOOLEAN NOT NULL DEFAULT FALSE', 'envio_costo_paqueteria NUMERIC(10,2)', 'envio_destino JSONB']) {
        await pool.query(`ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS ${k}`);
    }
    // Guías generadas con la paquetería (Envia.com). rastreo_url: página de
    // rastreo propia de esa guía (la ve el cliente; si es NULL se usa la de paqueterias.js).
    await pool.query('ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS rastreo_url TEXT');
    await pool.query(`CREATE TABLE IF NOT EXISTS envios_paqueteria (
    id               SERIAL PRIMARY KEY,
    pedido_id        INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
    proveedor        VARCHAR(20) NOT NULL DEFAULT 'envia',
    modo             VARCHAR(10) NOT NULL DEFAULT 'sandbox',
    carrier          VARCHAR(40) NOT NULL,
    servicio         VARCHAR(60),
    servicio_nombre  VARCHAR(120),
    guia             VARCHAR(60) NOT NULL,
    etiqueta_url     TEXT,
    rastreo_url      TEXT,
    costo            NUMERIC(12,2),
    moneda           VARCHAR(5) DEFAULT 'MXN',
    destino          JSONB,
    paquete          JSONB,
    estado           VARCHAR(40),
    entrega_estimada VARCHAR(30),
    eventos          JSONB NOT NULL DEFAULT '[]'::jsonb,
    consultado       TIMESTAMP,
    cancelada        BOOLEAN NOT NULL DEFAULT FALSE,
    cancelada_fecha  TIMESTAMP,
    creado_por       INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    fecha            TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_envios_paqueteria_pedido ON envios_paqueteria(pedido_id)');
    // Varias cajas, cancelación pendiente y último estado avisado de cada guía.
    for (const k of ["guias JSONB NOT NULL DEFAULT '[]'::jsonb", 'cancelacion_pendiente BOOLEAN NOT NULL DEFAULT FALSE', 'cancelacion_error VARCHAR(300)',
                     'cancelacion_intentos INTEGER NOT NULL DEFAULT 0', 'cancelacion_ultimo TIMESTAMP', 'clase_estado VARCHAR(12)', 'aviso_clase VARCHAR(12)']) {
        await pool.query(`ALTER TABLE envios_paqueteria ADD COLUMN IF NOT EXISTS ${k}`);
    }
    // La página de rastreo del sandbox de Envia (test.envia.com) no abre: esas guías usan el recorrido de Kozmok.
    await pool.query(`UPDATE pedidos SET rastreo_url = '/pedidos.html?pedido=' || id || '&recorrido=1' WHERE rastreo_url LIKE 'https://test.envia.com/%'`);
    await pool.query(`UPDATE envios_paqueteria SET rastreo_url = NULL WHERE rastreo_url LIKE 'https://test.envia.com/%'`);
    // Pedido sin pagar que el cliente regresó al carrito (no se muestra en Mis pedidos)
    await pool.query('ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS regresado_carrito BOOLEAN NOT NULL DEFAULT FALSE');
    if (!yaHabia.rows.length) await pool.query('UPDATE pedidos SET estado_notificado = estado');
    const yaHabiaPromo = await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'promociones' AND column_name = 'boletin_enviado'`);
    await pool.query('ALTER TABLE promociones ADD COLUMN IF NOT EXISTS boletin_enviado TIMESTAMP');
    if (!yaHabiaPromo.rows.length) await pool.query('UPDATE promociones SET boletin_enviado = CURRENT_TIMESTAMP');
    await pool.query('ALTER TABLE favoritos ADD COLUMN IF NOT EXISTS precio_aviso NUMERIC(12,2)');
    await pool.query('ALTER TABLE favoritos ADD COLUMN IF NOT EXISTS agotado_aviso BOOLEAN NOT NULL DEFAULT FALSE');
    // "Mantener sesión iniciada" y envío real de correos (Gmail).
    await pool.query('ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS recordar BOOLEAN NOT NULL DEFAULT FALSE');
    // Cómo se abrió cada sesión (contraseña, dos pasos, QR…) y detalles de
    // cada evento de seguridad (de dónde, qué navegador, veredicto).
    await pool.query('ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS metodo VARCHAR(40)');
    await pool.query('ALTER TABLE eventos_seguridad ADD COLUMN IF NOT EXISTS datos JSONB');
    await pool.query('ALTER TABLE qr_login ADD COLUMN IF NOT EXISTS ua_aprueba VARCHAR(300)').catch(() => null);
    await pool.query('ALTER TABLE correos_salida ADD COLUMN IF NOT EXISTS html TEXT');
    // Los correos que ya existían quedan como "sin_smtp" para no mandarlos
    // de golpe al configurar Gmail; los nuevos nacen "pendiente".
    await pool.query(`ALTER TABLE correos_salida ADD COLUMN IF NOT EXISTS estado VARCHAR(12) NOT NULL DEFAULT 'sin_smtp'`);
    await pool.query(`ALTER TABLE correos_salida ALTER COLUMN estado SET DEFAULT 'pendiente'`);
    await pool.query('ALTER TABLE correos_salida ADD COLUMN IF NOT EXISTS intentos INTEGER NOT NULL DEFAULT 0');
    await pool.query('ALTER TABLE correos_salida ADD COLUMN IF NOT EXISTS error VARCHAR(300)');
    await pool.query('ALTER TABLE correos_salida ADD COLUMN IF NOT EXISTS enviado TIMESTAMP');
    await pool.query('ALTER TABLE proveedores ADD COLUMN IF NOT EXISTS direccion VARCHAR(200)');
    const costo = await pool.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'productos' AND column_name = 'costo_unitario'`
    );
    if (costo.rows.length === 0) {
        await pool.query('ALTER TABLE productos ADD COLUMN costo_unitario NUMERIC(10,2) CHECK (costo_unitario >= 0)');
        await pool.query('UPDATE productos SET costo_unitario = ROUND(precio * 0.7, 2)');
    }
    await pool.query('ALTER TABLE ordenes_compra ADD COLUMN IF NOT EXISTS fecha_estimada DATE');
    await pool.query(`
        UPDATE ordenes_compra oc SET fecha_estimada = oc.fecha_creacion::date + pr.tiempo_entrega_dias
        FROM proveedores pr WHERE pr.id = oc.proveedor_id AND oc.fecha_estimada IS NULL`);
    await pool.query(`CREATE TABLE IF NOT EXISTS config_scm (clave VARCHAR(40) PRIMARY KEY, valor VARCHAR(40) NOT NULL)`);

    // Etapa 3: roles empresariales Administrador / Ventas / Logística.
    // vendedor y soporte pasan a Ventas; almacén pasa a Logística.
    const rolCheck = await pool.query(`
        SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
        WHERE c.conrelid = 'usuarios'::regclass AND c.contype = 'c' AND pg_get_constraintdef(c.oid) ILIKE '%rol%'`);
    if (!rolCheck.rows.some((r) => r.def.includes('logistica'))) {
        const viejos = await pool.query(`
            SELECT c.conname FROM pg_constraint c
            WHERE c.conrelid = 'usuarios'::regclass AND c.contype = 'c' AND pg_get_constraintdef(c.oid) ILIKE '%rol%'`);
        for (const v of viejos.rows) await pool.query(`ALTER TABLE usuarios DROP CONSTRAINT "${v.conname}"`);
        await pool.query(`UPDATE usuarios SET rol = 'ventas' WHERE rol IN ('vendedor','soporte')`);
        await pool.query(`UPDATE usuarios SET rol = 'logistica' WHERE rol = 'almacen'`);
        await pool.query(`ALTER TABLE usuarios ALTER COLUMN rol SET DEFAULT 'ventas'`);
        await pool.query(`ALTER TABLE usuarios ADD CONSTRAINT usuarios_rol_check CHECK (rol IN ('admin','ventas','logistica'))`);
        console.log('Roles migrados a Administrador / Ventas / Logística');
    }
    // Rol Soporte (cuenta dedicada a la atención de clientes): se agrega al
    // CHECK de bases anteriores. Ya no se convierte a Ventas.
    const rolCheck2 = await pool.query(`
        SELECT c.conname, pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
        WHERE c.conrelid = 'usuarios'::regclass AND c.contype = 'c' AND pg_get_constraintdef(c.oid) ILIKE '%rol%'`);
    if (!rolCheck2.rows.some((r) => r.def.includes('soporte'))) {
        for (const v of rolCheck2.rows) await pool.query(`ALTER TABLE usuarios DROP CONSTRAINT "${v.conname}"`);
        await pool.query(`ALTER TABLE usuarios ADD CONSTRAINT usuarios_rol_check CHECK (rol IN ('admin','ventas','logistica','soporte'))`);
        console.log('Rol Soporte agregado');
    }

    // Etapa 3: tablas propias del ERP.
    await pool.query(`CREATE TABLE IF NOT EXISTS estado_erp (
        id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        modo VARCHAR(10) NOT NULL DEFAULT 'auto' CHECK (modo IN ('auto','manual')),
        nivel VARCHAR(15) NOT NULL DEFAULT 'basico' CHECK (nivel IN ('basico','integrado','automatizado','optimizado')),
        nota VARCHAR(300), usuario_id INTEGER REFERENCES usuarios(id), actualizado TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS procesos_erp (
        id SERIAL PRIMARY KEY, pedido_id INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
        paso VARCHAR(30) NOT NULL, descripcion VARCHAR(300) NOT NULL, automatico BOOLEAN NOT NULL DEFAULT TRUE,
        usuario_id INTEGER REFERENCES usuarios(id), fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_procesos_erp_pedido ON procesos_erp(pedido_id)');
    await pool.query(`CREATE TABLE IF NOT EXISTS recursos_erp (
        id SERIAL PRIMARY KEY, nombre VARCHAR(120) NOT NULL,
        tipo VARCHAR(15) NOT NULL CHECK (tipo IN ('equipo','vehiculo','instalacion','presupuesto')),
        area VARCHAR(15) NOT NULL DEFAULT 'administracion' CHECK (area IN ('administracion','ventas','logistica')),
        descripcion VARCHAR(300), cantidad INTEGER NOT NULL DEFAULT 1 CHECK (cantidad >= 0),
        valor DECIMAL(12,2) NOT NULL DEFAULT 0 CHECK (valor >= 0),
        estado VARCHAR(15) NOT NULL DEFAULT 'disponible' CHECK (estado IN ('disponible','en_uso','mantenimiento','baja')),
        responsable_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL, fecha_registro TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS reportes_erp (
        id SERIAL PRIMARY KEY, nombre VARCHAR(120) NOT NULL, desde DATE, hasta DATE, datos JSONB NOT NULL,
        usuario_id INTEGER REFERENCES usuarios(id), fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // Verificación en dos pasos: método elegido por cada cuenta (correo o
    // app), secreto de la app y el último código usado (no se puede repetir).
    for (const t of ['clientes', 'usuarios']) {
        await pool.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS dosf_metodo VARCHAR(10) CHECK (dosf_metodo IN ('correo','app'))`);
        await pool.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS totp_secreto VARCHAR(64)`);
        await pool.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS totp_pendiente VARCHAR(64)`);
        await pool.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS totp_ultimo_paso BIGINT`);
        await pool.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS dosf_activado TIMESTAMP`);
    }
    // Inicios de sesión a medias: la contraseña ya fue correcta y falta el
    // código. El token viaja al navegador; aquí solo queda su huella.
    await pool.query(`CREATE TABLE IF NOT EXISTS desafios_2fa (
        id SERIAL PRIMARY KEY,
        token_hash CHAR(64) UNIQUE NOT NULL,
        tipo VARCHAR(10) NOT NULL CHECK (tipo IN ('cliente','usuario')),
        sujeto_id INTEGER NOT NULL,
        metodo VARCHAR(10) NOT NULL CHECK (metodo IN ('correo','app')),
        codigo_hash CHAR(64),
        codigo_expira TIMESTAMP,
        codigos_enviados INTEGER NOT NULL DEFAULT 0,
        ultimo_envio TIMESTAMP,
        intentos INTEGER NOT NULL DEFAULT 0,
        recordar BOOLEAN NOT NULL DEFAULT FALSE,
        ip VARCHAR(64),
        expira TIMESTAMP NOT NULL,
        usado BOOLEAN NOT NULL DEFAULT FALSE,
        creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_desafios_2fa_sujeto ON desafios_2fa(tipo, sujeto_id)');
    // Iniciar sesión con QR (solo tienda): la computadora muestra el QR y un
    // celular con sesión lo aprueba. Solo se guardan huellas de los tokens.
    await pool.query(`CREATE TABLE IF NOT EXISTS qr_login (
        id SERIAL PRIMARY KEY,
        codigo_hash CHAR(64) UNIQUE NOT NULL,      -- va en el QR
        secreto_hash CHAR(64) NOT NULL,            -- solo lo tiene la computadora
        digitos CHAR(2) NOT NULL,                  -- número que se elige en el celular
        estado VARCHAR(12) NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','escaneado','aprobado','rechazado','usado')),
        cliente_id INTEGER REFERENCES clientes(id) ON DELETE CASCADE,
        recordar BOOLEAN NOT NULL DEFAULT FALSE,
        ip_pide VARCHAR(64), ua_pide VARCHAR(300), ip_aprueba VARCHAR(64),
        expira TIMESTAMP NOT NULL,
        creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        resuelto TIMESTAMP)`);
    // Enlaces de "Activa tu cuenta" del equipo (solo se guarda la huella del token).
    await pool.query(`CREATE TABLE IF NOT EXISTS activaciones_usuario (
        id SERIAL PRIMARY KEY,
        usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
        token_hash CHAR(64) UNIQUE NOT NULL,
        expira TIMESTAMP NOT NULL,
        usado TIMESTAMP,
        creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
        ip VARCHAR(64),
        creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_activaciones_usuario ON activaciones_usuario(usuario_id)');
    // Enlaces de "¿Olvidaste tu contraseña?" del panel.
    await pool.query(`CREATE TABLE IF NOT EXISTS recuperaciones_usuario (
        id SERIAL PRIMARY KEY,
        usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
        token_hash CHAR(64) UNIQUE NOT NULL,
        expira TIMESTAMP NOT NULL,
        usado TIMESTAMP,
        ip VARCHAR(64),
        creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_recuperaciones_usuario ON recuperaciones_usuario(usuario_id)');
    // Severidad 'info': actividad normal de la cuenta (activar dos pasos,
    // cambiar la contraseña, abrir una pestaña vieja…). Se registra, pero no
    // se cuenta como alerta.
    await pool.query(`ALTER TABLE eventos_seguridad DROP CONSTRAINT IF EXISTS eventos_seguridad_severidad_check`);
    await pool.query(`ALTER TABLE eventos_seguridad ADD CONSTRAINT eventos_seguridad_severidad_check CHECK (severidad IN ('info','baja','media','alta'))`);
    await pool.query(`UPDATE eventos_seguridad SET severidad = 'info' WHERE severidad <> 'info' AND (
        (tipo = 'segundo_factor' AND detalle LIKE 'Activó%') OR (tipo = 'cambio_password' AND detalle NOT LIKE '%panel restablecida%')
        OR tipo IN ('desbloqueo','sesion_revocada_admin')
        OR (tipo = 'sesion_revocada' AND detalle ~ '\\((cerró sesión|cerrada por el cliente|cambio de contraseña|contraseña restablecida|cuenta activada con contraseña nueva|inactividad)\\)$'))`);
    await pool.query(`UPDATE eventos_seguridad SET severidad = 'baja' WHERE severidad IN ('media','alta') AND (
        (tipo = 'cambio_password' AND detalle LIKE '%panel restablecida%') OR (tipo = 'segundo_factor' AND detalle LIKE 'Desactivó%'))`);
    // Promociones más flexibles: filtro (categoría + marca + palabras) o selección de productos.
    await pool.query(`ALTER TABLE promociones ADD COLUMN IF NOT EXISTS marca VARCHAR(80)`);
    await pool.query(`ALTER TABLE promociones ADD COLUMN IF NOT EXISTS texto VARCHAR(120)`);
    await pool.query(`ALTER TABLE promociones DROP CONSTRAINT IF EXISTS promociones_alcance_check`);
    await pool.query(`ALTER TABLE promociones DROP CONSTRAINT IF EXISTS promociones_alcance`);
    await pool.query(`ALTER TABLE promociones ADD CONSTRAINT promociones_alcance_check CHECK (alcance IN ('todos','filtro','seleccion','categoria','producto'))`);
    await pool.query(`CREATE TABLE IF NOT EXISTS promocion_productos (
        promocion_id INTEGER NOT NULL REFERENCES promociones(id) ON DELETE CASCADE,
        producto_id  INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
        PRIMARY KEY (promocion_id, producto_id))`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_promocion_productos_prod ON promocion_productos(producto_id)');
    // Reseñas: respuesta pública del equipo y moderación.
    await pool.query(`ALTER TABLE resenas ADD COLUMN IF NOT EXISTS respuesta TEXT`);
    await pool.query(`ALTER TABLE resenas ADD COLUMN IF NOT EXISTS respuesta_fecha TIMESTAMP`);
    await pool.query(`ALTER TABLE resenas ADD COLUMN IF NOT EXISTS respuesta_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL`);
    await pool.query(`ALTER TABLE resenas ADD COLUMN IF NOT EXISTS oculta BOOLEAN NOT NULL DEFAULT FALSE`);
    // Reclamos de garantía con etapas, conversación y fotos.
    await pool.query(`CREATE TABLE IF NOT EXISTS reclamos_garantia (
        id SERIAL PRIMARY KEY,
        folio VARCHAR(20) NOT NULL,
        garantia_id INTEGER NOT NULL REFERENCES garantias(id) ON DELETE CASCADE,
        cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
        estado VARCHAR(12) NOT NULL DEFAULT 'recibido'
            CHECK (estado IN ('recibido','diagnostico','reparacion','reemplazo','listo','cerrado','rechazado')),
        resolucion VARCHAR(12) CHECK (resolucion IN ('reparacion','reemplazo','reembolso','sin_falla','no_cubierto')),
        descripcion TEXT NOT NULL,
        asignado_a INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
        cerrado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
        fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        fecha_cierre TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_reclamos_garantia ON reclamos_garantia(garantia_id)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_reclamos_cliente ON reclamos_garantia(cliente_id)');
    await pool.query(`CREATE TABLE IF NOT EXISTS reclamo_mensajes (
        id SERIAL PRIMARY KEY,
        reclamo_id INTEGER NOT NULL REFERENCES reclamos_garantia(id) ON DELETE CASCADE,
        autor VARCHAR(10) NOT NULL CHECK (autor IN ('cliente','equipo','sistema')),
        usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
        mensaje TEXT NOT NULL DEFAULT '',
        interno BOOLEAN NOT NULL DEFAULT FALSE,
        fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_reclamo_mensajes ON reclamo_mensajes(reclamo_id)');
    await pool.query(`CREATE TABLE IF NOT EXISTS reclamo_adjuntos (
        id SERIAL PRIMARY KEY,
        reclamo_id INTEGER NOT NULL REFERENCES reclamos_garantia(id) ON DELETE CASCADE,
        mensaje_id INTEGER REFERENCES reclamo_mensajes(id) ON DELETE CASCADE,
        nombre VARCHAR(80), tipo VARCHAR(20) NOT NULL, datos TEXT NOT NULL, tamano INTEGER,
        fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // Reclamos del sistema anterior (un solo texto en la garantía) → casos.
    const viejos = await pool.query(
        `SELECT id, cliente_id, reclamo_fecha, reclamo_desc, resuelto_fecha, resuelto_nota, resuelto_por, estado FROM garantias g
         WHERE reclamo_fecha IS NOT NULL AND cliente_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM reclamos_garantia r WHERE r.garantia_id = g.id)`);
    for (const v of viejos.rows) {
        const cerrado = v.estado !== 'activa' || !!v.resuelto_fecha;
        const rec = (await pool.query(
            `INSERT INTO reclamos_garantia (folio, garantia_id, cliente_id, estado, resolucion, descripcion, fecha, fecha_actualizacion, fecha_cierre, cerrado_por)
             VALUES ('RG-TMP', $1, $2, $3, $4, $5, $6::timestamp, $7::timestamp, $8::timestamp, $9) RETURNING id`,
            [v.id, v.cliente_id, cerrado ? 'cerrado' : 'recibido', cerrado ? (v.estado === 'usada' ? 'reparacion' : 'sin_falla') : null,
             v.reclamo_desc || 'Reclamo', v.reclamo_fecha, cerrado ? (v.resuelto_fecha || v.reclamo_fecha) : v.reclamo_fecha,
             cerrado ? (v.resuelto_fecha || v.reclamo_fecha) : null, v.resuelto_por])).rows[0];
        await pool.query(`UPDATE reclamos_garantia SET folio = 'RG-' || (1000 + id) WHERE id = $1`, [rec.id]);
        await pool.query(`INSERT INTO reclamo_mensajes (reclamo_id, autor, mensaje, fecha) VALUES ($1, 'cliente', $2, $3)`, [rec.id, v.reclamo_desc || 'Reclamo', v.reclamo_fecha]);
        if (v.resuelto_nota) await pool.query(`INSERT INTO reclamo_mensajes (reclamo_id, autor, usuario_id, mensaje, fecha) VALUES ($1, 'sistema', $2, $3, $4)`,
            [rec.id, v.resuelto_por, `Etapa: Cerrado\n${v.resuelto_nota}`, v.resuelto_fecha || v.reclamo_fecha]);
    }
    // Garantía Kozmok para lo ya entregado antes de este cambio (desde su entrega).
    const sinBase = await pool.query(
        `SELECT pi.id, pi.producto_id, pe.id AS pedido_id, pe.cliente_id, COALESCE(pe.fecha_entrega, pe.fecha_pedido)::date AS desde
         FROM pedido_items pi JOIN pedidos pe ON pe.id = pi.pedido_id
         WHERE pe.estado = 'entregado' AND pe.cliente_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM garantias g WHERE g.pedido_item_id = pi.id)`);
    for (const it of sinBase.rows) {
        const g = await pool.query(
            `INSERT INTO garantias (folio, codigo, pedido_id, pedido_item_id, cliente_id, producto_id, plan, meses, costo, inicio, vence, estado)
             VALUES ('GAR-TMP', $1, $2, $3, $4, $5, $6, $7::int, 0, $8::date, ($8::date + make_interval(months => $7::int))::date,
                     CASE WHEN ($8::date + make_interval(months => $7::int))::date < CURRENT_DATE THEN 'vencida' ELSE 'activa' END) RETURNING id`,
            [codigoGarantia(), it.pedido_id, it.id, it.cliente_id, it.producto_id, GARANTIA_BASE.plan, GARANTIA_BASE.meses, it.desde]);
        await pool.query(`UPDATE garantias SET folio = 'GAR-' || (100000 + id) WHERE id = $1`, [g.rows[0].id]);
    }

    await cupones.migrar();
    await pool.query(`CREATE TABLE IF NOT EXISTS ticket_adjuntos (
        id SERIAL PRIMARY KEY,
        ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        mensaje_id INTEGER REFERENCES ticket_mensajes(id) ON DELETE CASCADE,
        nombre VARCHAR(80), tipo VARCHAR(20) NOT NULL, datos TEXT NOT NULL, tamano INTEGER,
        fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_ticket_adjuntos ON ticket_adjuntos(ticket_id)');
    // Navegador y dispositivo de quien abrió el ticket (del User-Agent).
    await pool.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS navegador VARCHAR(80)');
    // Seguimiento: ticket nuevo ligado a uno resuelto o cerrado.
    await pool.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS ticket_origen_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL');
    // "¿Quedó resuelto?": lo que contestó el cliente sobre un ticket resuelto.
    await pool.query("ALTER TABLE tickets ADD COLUMN IF NOT EXISTS confirmacion VARCHAR(12) CHECK (confirmacion IN ('resuelto','no_resuelto'))");
    await pool.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS fecha_confirmacion TIMESTAMP');
    // Por qué se cerró (lo ve el cliente) y quién lo cerró.
    await pool.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS motivo_cierre TEXT');
    await pool.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS fecha_cierre TIMESTAMP');
    await pool.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS cerrado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL');
    // Solicitudes de seguimiento: el cliente ya no abre un seguimiento por su
    // cuenta; lo pide y Soporte lo aprueba (se crea el ticket ligado) o lo
    // rechaza con un motivo que el cliente ve.
    await pool.query(`CREATE TABLE IF NOT EXISTS seguimiento_solicitudes (
        id SERIAL PRIMARY KEY,
        ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        cliente_id INTEGER REFERENCES clientes(id) ON DELETE CASCADE,
        mensaje_id INTEGER REFERENCES ticket_mensajes(id) ON DELETE SET NULL,
        mensaje TEXT NOT NULL,
        estado VARCHAR(10) NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','aprobada','rechazada')),
        motivo TEXT,
        usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
        ticket_nuevo_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
        fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        fecha_resuelta TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_seg_sol_ticket ON seguimiento_solicitudes(ticket_id)');
    // Registros por confirmar: la cuenta se crea hasta escribir el código.
    await pool.query(`CREATE TABLE IF NOT EXISTS registros_pendientes (
        id SERIAL PRIMARY KEY,
        token_hash CHAR(64) UNIQUE NOT NULL,
        correo VARCHAR(150) NOT NULL,
        datos JSONB NOT NULL DEFAULT '{}'::jsonb,
        codigo_hash CHAR(64) NOT NULL,
        existe BOOLEAN NOT NULL DEFAULT FALSE,     -- el correo ya tenía cuenta: ningún código sirve
        intentos INTEGER NOT NULL DEFAULT 0,
        enviado TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expira TIMESTAMP NOT NULL,
        creado TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_reg_pend_correo ON registros_pendientes(correo)');
    await pool.query(SQL_BANDEJA_CORREO);
    // Avisos del cliente (campana de la tienda) y trigger de estado de pedidos.
    await pool.query(SQL_NOTIFICACIONES_CLIENTE);
    await pool.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS dispositivo VARCHAR(60)');
    // Errores del servidor con el folio que vio el usuario.
    await pool.query(`CREATE TABLE IF NOT EXISTS errores_servidor (
        id SERIAL PRIMARY KEY, folio VARCHAR(12) NOT NULL, metodo VARCHAR(8), ruta VARCHAR(200), mensaje VARCHAR(300),
        usuario_id INTEGER, cliente_id INTEGER, fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_errores_folio ON errores_servidor(folio)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_errores_fecha ON errores_servidor(fecha DESC)');
    await notif.migrar();
    // Control interno: bitácora encadenada, fechas del servidor y registros
    // que no se pueden reescribir (va al final: necesita todas las tablas).
    await pool.query(require('fs').readFileSync(path.join(__dirname, 'db', 'control_interno.sql'), 'utf8'));
    // Guía del producto de cambio de una devolución (la tabla se crea arriba).
    await pool.query('ALTER TABLE envios_paqueteria ADD COLUMN IF NOT EXISTS devolucion_id INTEGER REFERENCES devoluciones(id) ON DELETE CASCADE');
    for (const k of ['guia VARCHAR(50)', 'transportista VARCHAR(100)']) await pool.query(`ALTER TABLE devoluciones ADD COLUMN IF NOT EXISTS ${k}`);
}

// Página no encontrada: la API responde JSON; el resto, la página 404 de la tienda.
app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ message: 'Ruta no encontrada' });
    res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});

// Si el servidor se detiene, que la consola diga por qué (antes se cerraba
// sin decir nada y no se sabía si fue Ctrl+C, un error o otra cosa).
process.on('SIGINT', () => { console.log('\nServidor detenido con Ctrl+C.'); process.exit(0); });
process.on('uncaughtException', (err, origen) => {
    console.error(`\nEl servidor se cerró por un error (${origen}):\n`, err && err.stack || err);
    process.exit(1);
});
const INICIO_SERVIDOR = Date.now();
// Si se queda sin nada que hacer (algo cerró la conexión de escucha), Node
// termina con código 0 sin avisar: esto lo dice.
process.on('beforeExit', () => console.error('\nEl servidor se quedó sin tareas y se cerró solo (se cerró la conexión de escucha).'));
process.on('exit', (codigo) => {
    const min = Math.round((Date.now() - INICIO_SERVIDOR) / 60000);
    console.error(`El servidor se detuvo (código ${codigo}) a las ${new Date().toLocaleTimeString('es-MX')}, después de ${min} min encendido.`);
});
// Intenta abrir también el puerto web (80). En Windows suele funcionar sin
// permisos especiales; falla si otro programa lo usa (IIS, Skype, otro
// servidor) y en Linux/Mac sin permisos de administrador.
function abrirPuertoWeb() {
    return new Promise((resolve) => {
        if (!PUERTO_WEB || Number(PUERTO_WEB) === Number(PORT)) return resolve(null);
        const srv = require('http').createServer(app);
        srv.once('error', (e) => resolve(e.code === 'EADDRINUSE'
            ? `el puerto ${PUERTO_WEB} lo está usando otro programa (IIS, Skype u otro servidor)`
            : e.code === 'EACCES' ? `el sistema no deja usar el puerto ${PUERTO_WEB} sin permisos de administrador` : e.message));
        srv.listen(PUERTO_WEB, HOST, () => { ESTADO_80.activo = true; resolve(null); });
    });
}

// HTTPS con el certificado de certs/ (si existe). Si el 443 está ocupado
// (VMware, Skype, IIS…) prueba el 3443.
function abrirHttps() {
    return new Promise((resolve) => {
        if (HTTPS_CFG.apagado) return resolve('HTTPS=no en el .env');
        const fs = require('fs');
        if (!fs.existsSync(HTTPS_CFG.cert) || !fs.existsSync(HTTPS_CFG.key)) return resolve(null);   // sin certificado: solo http, sin aviso
        let opciones;
        try { opciones = { cert: fs.readFileSync(HTTPS_CFG.cert), key: fs.readFileSync(HTTPS_CFG.key) }; }
        catch (e) { return resolve(`no se pudo leer el certificado (${e.message})`); }
        const intentar = (puerto, alterno) => {
            const srv = require('https').createServer(opciones, app);
            srv.once('error', (e) => {
                if (alterno && (e.code === 'EADDRINUSE' || e.code === 'EACCES')) return intentar(alterno, null);
                resolve(e.code === 'EADDRINUSE' ? `el puerto ${puerto} está ocupado` : e.message);
            });
            srv.listen(puerto, HOST, () => { ESTADO_HTTPS.activo = true; ESTADO_HTTPS.puerto = puerto; resolve(null); });
        };
        intentar(HTTPS_CFG.puerto, HTTPS_CFG.puerto === 443 ? 3443 : null);
    });
}

app.listen(PORT, HOST, async () => {
    const fallo80 = await abrirPuertoWeb();
    const falloHttps = await abrirHttps();
    const P = sufijoPuerto();
    const puertos = [ESTADO_HTTPS.activo ? `${ESTADO_HTTPS.puerto} (HTTPS)` : null, ESTADO_80.activo ? PUERTO_WEB : null, PORT].filter(Boolean);
    console.log(`Kozmok escuchando en ${puertos.length > 1 ? 'los puertos ' + puertos.join(', ') : 'el puerto ' + PORT}${ESTADO_HTTPS.activo ? ' — conexión cifrada: las páginas por http se mandan a https' : ''}:`);
    console.log(`   Tienda:          ${origenDe('localhost')}`);
    console.log(`   Panel de admin:  ${origenDe('localhost')}${panel.prefijo}login.html${panel.oculto ? '   (dirección secreta: no la compartas)' : ''}`);
    if (HOST === '0.0.0.0' || HOST === '::') {
        const mostrarRed = (titulo) => {
            const ips = ipsDeRed();
            if (!ips.length) { console.log('Sin red local detectada: solo se puede abrir desde esta computadora.'); return; }
            console.log(titulo);
            if (MDNS_NOMBRE) {
                console.log(`   Con nombre fijo (no cambia aunque cambie la IP):`);
                console.log(`   Tienda:          ${origenDe(MDNS_NOMBRE)}`);
                console.log(`   Panel de admin:  ${origenDe(MDNS_NOMBRE)}${panel.prefijo}login.html`);
                console.log('   Por IP (si algún celular no abre el nombre):');
            }
            ips.forEach((x) => {
                console.log(`   Tienda:          ${origenDe(x.ip)}   (${x.nombre})`);
                console.log(`   Panel de admin:  ${origenDe(x.ip)}${panel.prefijo}login.html`);
            });
        };
        mostrarRed('Desde un celular en la misma red Wi-Fi abre:');
        if (MDNS_NOMBRE) require('./mdns.js').iniciar({ nombre: MDNS_NOMBRE });
        // Si cambia la red (otro Wi-Fi, se fue la señal y volvió), se avisa la
        // dirección nueva sin reiniciar el servidor.
        let redAntes = ipsDeRed().map((x) => x.ip).sort().join(',');
        setInterval(() => {
            const ahora = ipsDeRed().map((x) => x.ip).sort().join(',');
            if (ahora === redAntes) return;
            redAntes = ahora;
            console.log(`\n[${new Date().toLocaleTimeString('es-MX')}] Cambió la red.`);
            mostrarRed('Direcciones nuevas:');
        }, 10000).unref();
    } else console.log(`Solo disponible en ${HOST} (HOST en .env).`);
    if (falloHttps) console.log(`HTTPS: no se abrió porque ${falloHttps}. La tienda sigue por http.`);
    else if (!ESTADO_HTTPS.activo) console.log('HTTPS: apagado (no hay certificado). Para cifrar la conexión: npm run certificado y reinicia.');
    else console.log(`HTTPS: activo. Celulares: instala una vez el certificado desde http://${MDNS_NOMBRE || (ipsDeRed()[0] || {}).ip || 'localhost'}${ESTADO_80.activo && PUERTO_WEB === 80 ? '' : ':' + PORT}/kozmok-ca.crt (ver SEGURIDAD.md).`);
    if (fallo80) console.log(`Puerto ${PUERTO_WEB}: no se abrió porque ${fallo80}. La tienda sigue en el puerto ${PORT}. (PUERTO_WEB=no en el .env quita este intento.)`);
    // Ping a la base para dejar claro en el arranque si conectó o no.
    try {
        const r = await pool.query('SELECT COUNT(*)::int AS n FROM productos');
        console.log(`Base de datos: conectada (${dbConfig.database}@${dbConfig.host}:${dbConfig.port}) - ${r.rows[0].n} productos`);
        if (usaValoresPorDefecto) console.log('Aviso: no hay archivo .env; se usa la contraseña de PostgreSQL por defecto. Copia .env.example como .env.');
        await migrarEsquema();
        console.log(envia.configurado()
            ? `Guías de envío: Envia.com (${envia.CFG.modo === 'live' ? 'producción: guías reales con cobro' : 'sandbox: guías de prueba, sin cobro'}) con ${envia.CFG.paqueterias.join(', ')}.`
            : `Guías de envío: se capturan a mano (para generarlas con Envia.com falta en el .env: ${envia.faltantes().join(', ')}).`);
        console.log(`Seguridad: sesiones en cookie HttpOnly, bloqueo tras ${seg.CONFIG.maxFallosCuenta} intentos, filtro SQL "${seg.CONFIG.filtroSQL}".`);
        const e4 = await pool.query(`SELECT to_regclass('public.monederos') AS t`);
        if (!e4.rows[0].t) console.error('  Faltan las tablas de la Etapa 4 (carrito, pagos, promociones, impuestos, monedero): vuelve a cargar db/database.sql.');
        if (correo.configurado()) {
            const v = await correo.verificar();
            console.log(v.ok
                ? `Correo: Gmail conectado como ${correo.CFG.usuario}; los correos se envían de verdad.`
                : `Correo: NO se pudo entrar a ${correo.CFG.usuario} — ${v.motivo} Los correos quedan en el panel (Seguridad → Correos enviados) y se reintentan.`);
            despacharCorreos();
            setInterval(despacharCorreos, 30 * 1000);
        } else {
            console.log('Correo: sin cuenta de Gmail en el .env (SMTP_USUARIO / SMTP_PASSWORD); los correos solo se guardan en el panel.');
        }
        await tareasPeriodicas();
        setInterval(tareasPeriodicas, 60 * 1000);
        // Avisos del panel más seguido (cada 15 s): solo busca registros
        // nuevos, así un mensaje de un cliente llega casi al momento.
        let revisandoNotif = false;
        setInterval(async () => {
            if (revisandoNotif) return;
            revisandoNotif = true;
            try { await notif.revisar(); } catch { /* se reintenta */ } finally { revisandoNotif = false; }
        }, 15 * 1000);
    } catch (err) {
        if (/relation .* does not exist/i.test(err.message)) {
            console.error(`Base de datos: conectada a ${dbConfig.database}, pero SIN TABLAS. Carga db/database.sql.`);
        } else {
            console.error(`Base de datos: SIN CONEXION — ${err.message}`);
            console.error('  Revisa que PostgreSQL esté encendido y que db.config.js tenga usuario/contraseña/puerto correctos.');
        }
    }
});
