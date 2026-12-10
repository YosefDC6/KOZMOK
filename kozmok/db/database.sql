-- =========================================================
--  Kozmok CRM - Base de datos completa (PostgreSQL)
--  Tienda de electrónica / cómputo (laptops, PCs, componentes,
--  periféricos) con CRM, ventas, inventario y chatbot.
--
--  ARCHIVO ÚNICO: esquema + datos de ejemplo + contraseñas.
--  Las contraseñas de prueba se generan aquí mismo con
--  bcrypt vía pgcrypto (crypt + gen_salt('bf')), así que NO
--  hace falta correr ningún script de Node aparte.
--
--  Uso:
--     CREATE DATABASE kozmok;
--     psql -U postgres -d kozmok -f db/database.sql
--
--  Se puede volver a ejecutar: primero borra todo y recrea.
-- =========================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------
-- LIMPIEZA (para poder re-ejecutar el archivo)
-- ---------------------------------------------------------
DROP TABLE IF EXISTS seguimiento_solicitudes CASCADE;
DROP TABLE IF EXISTS notificaciones_cliente  CASCADE;
DROP TABLE IF EXISTS ticket_adjuntos         CASCADE;
DROP TABLE IF EXISTS cupones                 CASCADE;
DROP TABLE IF EXISTS cupon_lotes             CASCADE;
DROP TABLE IF EXISTS promocion_productos     CASCADE;
DROP TABLE IF EXISTS errores_servidor        CASCADE;
DROP TABLE IF EXISTS notificaciones          CASCADE;
DROP TABLE IF EXISTS notif_cursor            CASCADE;
DROP TABLE IF EXISTS notif_stock             CASCADE;
DROP TABLE IF EXISTS correos_salida          CASCADE;
DROP TABLE IF EXISTS recuperaciones          CASCADE;
DROP TABLE IF EXISTS eventos_seguridad       CASCADE;
DROP TABLE IF EXISTS bloqueos                CASCADE;
DROP TABLE IF EXISTS intentos_login          CASCADE;
DROP TABLE IF EXISTS sesiones                CASCADE;
DROP TABLE IF EXISTS movimientos_monedero    CASCADE;
DROP TABLE IF EXISTS monederos               CASCADE;
DROP TABLE IF EXISTS pagos                   CASCADE;
DROP TABLE IF EXISTS promociones             CASCADE;
DROP TABLE IF EXISTS impuestos               CASCADE;
DROP TABLE IF EXISTS carrito_detalle         CASCADE;
DROP TABLE IF EXISTS carrito                 CASCADE;
DROP TABLE IF EXISTS recursos_erp            CASCADE;
DROP TABLE IF EXISTS reportes_erp            CASCADE;
DROP TABLE IF EXISTS procesos_erp            CASCADE;
DROP TABLE IF EXISTS estado_erp              CASCADE;
DROP TABLE IF EXISTS garantias               CASCADE;
DROP TABLE IF EXISTS ticket_mensajes         CASCADE;
DROP TABLE IF EXISTS tickets                 CASCADE;
DROP TABLE IF EXISTS resenas                 CASCADE;
DROP TABLE IF EXISTS movimientos_puntos      CASCADE;
DROP TABLE IF EXISTS favoritos               CASCADE;
DROP TABLE IF EXISTS metodos_pago            CASCADE;
DROP TABLE IF EXISTS direcciones             CASCADE;
DROP TABLE IF EXISTS chatbot_consultas       CASCADE;
DROP TABLE IF EXISTS config_scm              CASCADE;
DROP TABLE IF EXISTS ordenes_compra          CASCADE;
DROP TABLE IF EXISTS movimientos_inventario  CASCADE;
DROP TABLE IF EXISTS pedido_items            CASCADE;
DROP TABLE IF EXISTS pedidos                 CASCADE;
DROP TABLE IF EXISTS carrito_items           CASCADE;
DROP TABLE IF EXISTS metricas_clientes       CASCADE;
DROP TABLE IF EXISTS interacciones           CASCADE;
DROP TABLE IF EXISTS clientes                CASCADE;
DROP TABLE IF EXISTS productos               CASCADE;
DROP TABLE IF EXISTS categorias              CASCADE;
DROP TABLE IF EXISTS proveedores             CASCADE;
DROP TABLE IF EXISTS usuarios                CASCADE;

DROP SEQUENCE IF EXISTS folio_erp_seq;

DROP FUNCTION IF EXISTS actualizar_fecha()                 CASCADE;
DROP FUNCTION IF EXISTS actualizar_metricas_interaccion()  CASCADE;
DROP FUNCTION IF EXISTS actualizar_metricas_compra()       CASCADE;
DROP FUNCTION IF EXISTS sincronizar_pago()                 CASCADE;
DROP FUNCTION IF EXISTS crear_monedero_cliente()           CASCADE;


-- =========================================================
-- 1. ESQUEMA
-- =========================================================

-- ---------------------------------------------------------
-- USUARIOS INTERNOS (roles empresariales: admin / ventas / logistica / soporte)
-- ---------------------------------------------------------
CREATE TABLE usuarios (
    id                  SERIAL PRIMARY KEY,
    nombre              VARCHAR(150) NOT NULL,
    email               VARCHAR(150) UNIQUE NOT NULL,
    password_hash       VARCHAR(200) NOT NULL,
    -- TRUE si al entrar la contraseña no cumplió la política actual
    password_debil      BOOLEAN NOT NULL DEFAULT FALSE,
    cambiar_password    BOOLEAN NOT NULL DEFAULT FALSE,   -- contraseña que otra persona conoce: pedir cambio al entrar
    telefono            VARCHAR(30),
    -- Roles empresariales (ERP): administrador, ventas y logística.
    -- Para agregar uno nuevo: añádelo aquí, en ROLES_INTERNOS y
    -- PERMISOS_API (server.js) y en PERMISOS (public/admin/js/permisos.js).
    rol                 VARCHAR(20) NOT NULL DEFAULT 'ventas'
                         CONSTRAINT usuarios_rol_check CHECK (rol IN ('admin','ventas','logistica','soporte')),
    activo              BOOLEAN DEFAULT TRUE,
    ultimo_login        TIMESTAMP,
    fecha_creacion      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------
-- PROVEEDORES
-- ---------------------------------------------------------
CREATE TABLE proveedores (
    id                  SERIAL PRIMARY KEY,
    nombre              VARCHAR(150) NOT NULL,
    contacto            VARCHAR(150),
    email               VARCHAR(150),
    telefono            VARCHAR(30),
    direccion           VARCHAR(200),
    -- tiempo de entrega promedio, en días: base de la estrategia de
    -- reabastecimiento (punto de reorden = demanda x tiempo de entrega).
    tiempo_entrega_dias INTEGER NOT NULL DEFAULT 7 CHECK (tiempo_entrega_dias > 0),
    activo              BOOLEAN DEFAULT TRUE,
    fecha_creacion      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------
-- CATEGORÍAS DE PRODUCTO
-- ---------------------------------------------------------
CREATE TABLE categorias (
    id     SERIAL PRIMARY KEY,
    nombre VARCHAR(80) UNIQUE NOT NULL,   -- Laptops, PC de escritorio, Componentes, Periféricos, Monitores, Accesorios
    icono  VARCHAR(10)
);

-- ---------------------------------------------------------
-- PRODUCTOS (equipo de cómputo)
-- ---------------------------------------------------------
CREATE TABLE productos (
    id                  SERIAL PRIMARY KEY,
    nombre              VARCHAR(180) NOT NULL,
    descripcion         TEXT,
    categoria_id        INTEGER REFERENCES categorias(id),
    marca               VARCHAR(80),
    precio              NUMERIC(10,2) NOT NULL CHECK (precio >= 0),
    stock               INTEGER DEFAULT 0 CHECK (stock >= 0),
    stock_minimo        INTEGER DEFAULT 5,
    -- especificaciones técnicas
    procesador          VARCHAR(120),
    ram_gb              INTEGER,
    almacenamiento      VARCHAR(80),   -- p.ej. "512GB SSD NVMe"
    tarjeta_grafica     VARCHAR(120),
    pantalla            VARCHAR(80),
    -- etiquetas de uso, usadas por el chatbot de recomendaciones
    uso_recomendado     TEXT[] DEFAULT '{}',  -- {gaming,oficina,diseno,programacion,estudiante,streaming,servidor}
    imagen_url          TEXT,
    proveedor_id        INTEGER REFERENCES proveedores(id),
    vendedor_id         INTEGER REFERENCES usuarios(id),
    activo              BOOLEAN DEFAULT TRUE,
    -- Etapa 4 (comercialización): aparece en "Destacados" de la portada
    destacado           BOOLEAN NOT NULL DEFAULT FALSE,
    restock             VARCHAR(10) DEFAULT 'push' CHECK (restock IN ('push','pull')),
    -- lo que cuesta comprarlo al proveedor (para valorar los pedidos de reposición)
    costo_unitario      NUMERIC(10,2) CHECK (costo_unitario >= 0),
    -- material / construcción (ids de public/js/materiales.js: aluminio, acero, vidrio…)
    materiales          TEXT[] NOT NULL DEFAULT '{}',
    -- compatibilidad para el Armador de PC (solo aplica a categoría "Componentes")
    tipo_componente     VARCHAR(20) CHECK (tipo_componente IS NULL OR tipo_componente IN
                         ('cpu','placa_base','ram','gpu','almacenamiento','fuente','gabinete')),
    socket              VARCHAR(20),  -- p.ej. "AM5", "AM4" (cpu y placa_base)
    ram_tipo            VARCHAR(10),  -- "DDR4" / "DDR5" (ram y placa_base)
    formato             VARCHAR(20),  -- "ATX" / "MicroATX" (placa_base y gabinete)
    consumo_w           INTEGER,      -- consumo estimado en watts (cpu y gpu)
    potencia_w          INTEGER,      -- capacidad de salida en watts (fuente)
    fecha_creacion      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_productos_categoria ON productos(categoria_id);
CREATE INDEX idx_productos_uso ON productos USING GIN (uso_recomendado);

-- ---------------------------------------------------------
-- CLIENTES  (front de tienda + CRM)
-- ---------------------------------------------------------
CREATE TABLE clientes (
    id                  SERIAL PRIMARY KEY,
    nombre              VARCHAR(150) NOT NULL,
    correo              VARCHAR(150) UNIQUE NOT NULL,
    password            VARCHAR(200) NOT NULL,
    telefono            VARCHAR(30),
    empresa             VARCHAR(150),
    direccion           VARCHAR(200),
    ciudad              VARCHAR(100),
    estado              VARCHAR(100),
    codigo_postal       VARCHAR(15),
    fecha_nacimiento    DATE,
    genero              VARCHAR(20),
    estado_cliente      VARCHAR(20) DEFAULT 'activo' CHECK (estado_cliente IN ('activo','inactivo')),
    etapa_crm           VARCHAR(20) DEFAULT 'Prospecto'
                         CHECK (etapa_crm IN ('Prospecto','Activo','Frecuente','Inactivo')),
    -- preferencias del cliente en su cuenta (notificaciones, tema, etc.)
    preferencias        JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- saldo de puntos de recompensas (Club Kozmok)
    puntos              INTEGER NOT NULL DEFAULT 0,
    -- código del socio para el QR de la tarjeta virtual (tienda física)
    codigo_socio        VARCHAR(14) UNIQUE,
    -- Verificación de correo: código de 6 dígitos (solo se guarda su hash).
    -- Las cuentas de ejemplo y las del CRM nacen verificadas; las que se
    -- registran en la tienda con Gmail configurado, no.
    correo_verificado     BOOLEAN NOT NULL DEFAULT TRUE,
    -- TRUE si al entrar la contraseña no cumplió la política actual
    password_debil        BOOLEAN NOT NULL DEFAULT FALSE,
    verificacion_hash     VARCHAR(64),
    verificacion_expira   TIMESTAMP,
    verificacion_intentos INTEGER NOT NULL DEFAULT 0,
    verificacion_enviada  TIMESTAMP,
    -- enlace "dejar de recibir estos correos" (boletín y avisos)
    token_baja            VARCHAR(40) DEFAULT md5(random()::text || clock_timestamp()::text),
    fecha_registro      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    ultimo_login        TIMESTAMP,
    fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------
-- INTERACCIONES CRM (historial centralizado por cliente)
-- ---------------------------------------------------------
CREATE TABLE interacciones (
    id           SERIAL PRIMARY KEY,
    cliente_id   INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    usuario_id   INTEGER REFERENCES usuarios(id),
    tipo         VARCHAR(20) NOT NULL CHECK (tipo IN ('llamada','correo','reunion','chat','soporte')),
    descripcion  TEXT NOT NULL,
    fecha        TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_interacciones_cliente ON interacciones(cliente_id);

-- ---------------------------------------------------------
-- MÉTRICAS DE CLIENTE (para el dashboard CRM)
-- ---------------------------------------------------------
CREATE TABLE metricas_clientes (
    cliente_id             INTEGER PRIMARY KEY REFERENCES clientes(id) ON DELETE CASCADE,
    total_interacciones    INTEGER DEFAULT 0,
    total_compras          INTEGER DEFAULT 0,
    valor_total_compras    NUMERIC(12,2) DEFAULT 0,
    ticket_promedio        NUMERIC(12,2) DEFAULT 0,
    ultima_interaccion     TIMESTAMP,
    dias_sin_contacto      INTEGER DEFAULT 0
);

-- ---------------------------------------------------------
-- CARRITO (Etapa 4): un cliente tiene UN carrito y el carrito
-- tiene muchos productos (carrito_detalle). precio_unitario es
-- el precio al momento de agregarlo; al pagar se vuelve a validar
-- precio y stock contra el catálogo.
-- ---------------------------------------------------------
CREATE TABLE carrito (
    id                  SERIAL PRIMARY KEY,
    cliente_id          INTEGER NOT NULL UNIQUE REFERENCES clientes(id) ON DELETE CASCADE,
    -- activo = tiene productos / se está usando; convertido = se pagó
    -- (se vació al generar el pedido) y vuelve a 'activo' al agregar algo.
    estado              VARCHAR(12) NOT NULL DEFAULT 'activo'
                         CHECK (estado IN ('activo','convertido','abandonado')),
    fecha_creacion      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE carrito_detalle (
    id              SERIAL PRIMARY KEY,
    carrito_id      INTEGER NOT NULL REFERENCES carrito(id) ON DELETE CASCADE,
    producto_id     INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
    cantidad        INTEGER NOT NULL CHECK (cantidad > 0),
    precio_unitario NUMERIC(10,2) NOT NULL CHECK (precio_unitario >= 0),
    -- garantía extendida opcional para esta línea del carrito
    garantia_clave  VARCHAR(10) NOT NULL DEFAULT 'none',
    garantia_plan   VARCHAR(40),
    garantia_meses  INTEGER NOT NULL DEFAULT 0,
    garantia_costo  NUMERIC(10,2) NOT NULL DEFAULT 0,
    fecha_agregado  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (carrito_id, producto_id)
);
CREATE INDEX idx_carrito_detalle_carrito ON carrito_detalle(carrito_id);

-- ---------------------------------------------------------
-- IMPUESTOS (Etapa 4 · configurador del cálculo de impuestos)
-- Se aplican todos los que estén activos sobre el subtotal
-- (después de promociones). Se configuran en el panel.
-- ---------------------------------------------------------
CREATE TABLE impuestos (
    id                  SERIAL PRIMARY KEY,
    nombre              VARCHAR(60) NOT NULL UNIQUE,
    porcentaje          NUMERIC(5,2) NOT NULL CHECK (porcentaje >= 0 AND porcentaje <= 100),
    descripcion         VARCHAR(200),
    estado              VARCHAR(10) NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo','inactivo')),
    fecha_creacion      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------
-- PROMOCIONES (Etapa 4 · comercialización)
--   tipo_descuento: porcentaje (% del precio) o monto ($ por pieza)
--   alcance: todos los productos; filtro (categoría, marca y/o palabras
--   del nombre, combinables); o selección de productos uno por uno
--   (promocion_productos). 'categoria' y 'producto' son del formato anterior.
--   Solo aplica si está activa y dentro de su vigencia. Si a un
--   producto le tocan varias, se usa la que más descuenta.
-- ---------------------------------------------------------
CREATE TABLE promociones (
    id              SERIAL PRIMARY KEY,
    nombre          VARCHAR(100) NOT NULL,
    descripcion     VARCHAR(300),
    tipo_descuento  VARCHAR(12) NOT NULL CHECK (tipo_descuento IN ('porcentaje','monto')),
    valor           NUMERIC(10,2) NOT NULL CHECK (valor > 0),
    alcance         VARCHAR(10) NOT NULL DEFAULT 'todos' CHECK (alcance IN ('todos','filtro','seleccion','categoria','producto')),
    categoria_id    INTEGER REFERENCES categorias(id) ON DELETE CASCADE,
    producto_id     INTEGER REFERENCES productos(id) ON DELETE CASCADE,
    marca           VARCHAR(80),     -- filtro: solo esta marca
    texto           VARCHAR(120),    -- filtro: palabras del nombre separadas por coma ("mouse, teclado")
    fecha_inicio    TIMESTAMP NOT NULL,
    fecha_fin       TIMESTAMP NOT NULL,
    estado          VARCHAR(10) NOT NULL DEFAULT 'activa' CHECK (estado IN ('activa','inactiva')),
    -- se muestra en el banner de promociones de la portada
    mostrar_banner  BOOLEAN NOT NULL DEFAULT TRUE,
    -- cuándo se anunció a los suscritos del boletín (una sola vez)
    boletin_enviado TIMESTAMP,
    usuario_id      INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    fecha_creacion  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT promociones_vigencia CHECK (fecha_fin > fecha_inicio),
    CONSTRAINT promociones_porcentaje CHECK (tipo_descuento <> 'porcentaje' OR valor <= 100)
);

-- Productos elegidos uno por uno para una promoción (alcance 'seleccion')
CREATE TABLE promocion_productos (
    promocion_id INTEGER NOT NULL REFERENCES promociones(id) ON DELETE CASCADE,
    producto_id  INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
    PRIMARY KEY (promocion_id, producto_id)
);
CREATE INDEX idx_promocion_productos_prod ON promocion_productos(producto_id);
CREATE INDEX idx_promociones_vigencia ON promociones(estado, fecha_inicio, fecha_fin);

-- ---------------------------------------------------------
-- PEDIDOS
-- ---------------------------------------------------------
CREATE TABLE pedidos (
    id                    SERIAL PRIMARY KEY,
    numero_orden          VARCHAR(40) UNIQUE NOT NULL,
    cliente_id            INTEGER REFERENCES clientes(id),
    vendedor_id           INTEGER REFERENCES usuarios(id),
    -- ERP: de dónde viene la orden. 'en_linea' = la hizo el cliente en la
    -- tienda; 'erp' = la registró el equipo desde el panel (Órdenes ERP).
    -- En las órdenes ERP, vendedor_id es el usuario interno que la capturó.
    origen                VARCHAR(10) NOT NULL DEFAULT 'en_linea'
                           CHECK (origen IN ('en_linea','erp')),
    subtotal              NUMERIC(12,2) NOT NULL DEFAULT 0,
    impuestos             NUMERIC(12,2) NOT NULL DEFAULT 0,
    envio                 NUMERIC(12,2) NOT NULL DEFAULT 0,
    -- descuento = puntos del Club canjeados; descuento_promocion = promociones
    descuento             NUMERIC(12,2) NOT NULL DEFAULT 0,
    descuento_promocion   NUMERIC(12,2) NOT NULL DEFAULT 0,
    -- desglose de los impuestos aplicados: [{nombre, porcentaje, monto}]
    impuestos_detalle     JSONB NOT NULL DEFAULT '[]'::jsonb,
    total                 NUMERIC(12,2) NOT NULL DEFAULT 0,
    estado                VARCHAR(20) DEFAULT 'pendiente'
                           CHECK (estado IN ('pendiente','confirmado','procesando','enviado','entregado','cancelado')),
    metodo_pago           VARCHAR(60),
    -- tipo de método (lo usa la tabla pagos); metodo_pago es el texto legible
    metodo_tipo           VARCHAR(14)
                           CHECK (metodo_tipo IS NULL OR metodo_tipo IN
                                  ('tarjeta','paypal','spei','tienda','monedero','efectivo','transferencia')),
    -- Estado del pago (tarjeta = pagado al instante; SPEI / pago en tienda
    -- = pendiente hasta que se registre el pago). pago_referencia es el
    -- código que el cliente usa para pagar SPEI o presentar en caja.
    pago_estado           VARCHAR(12) NOT NULL DEFAULT 'pagado'
                           CHECK (pago_estado IN ('pagado','pendiente')),
    pago_referencia       VARCHAR(40),
    pago_vence            TIMESTAMP,
    pago_reportado        BOOLEAN NOT NULL DEFAULT false,
    direccion_envio       VARCHAR(200),
    notas                 TEXT,
    numero_guia           VARCHAR(50),
    transportista         VARCHAR(100),
    fecha_pedido          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    -- último estado que ya se avisó por correo al cliente
    estado_notificado     VARCHAR(20),
    regresado_carrito     BOOLEAN NOT NULL DEFAULT FALSE,
    fecha_confirmacion    TIMESTAMP,
    fecha_envio           TIMESTAMP,
    fecha_entrega         TIMESTAMP,
    fecha_actualizacion   TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Folio consecutivo de las órdenes de clientes del ERP: OR-001, OR-002, ...
CREATE SEQUENCE folio_erp_seq START 1;

CREATE TABLE pedido_items (
    id                SERIAL PRIMARY KEY,
    pedido_id         INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
    producto_id       INTEGER REFERENCES productos(id),
    cantidad          INTEGER NOT NULL CHECK (cantidad > 0),
    precio_unitario   NUMERIC(10,2) NOT NULL,
    subtotal          NUMERIC(12,2) NOT NULL,
    -- garantía extendida contratada para esta línea (0 = sin garantía)
    garantia_plan     VARCHAR(40),
    garantia_meses    INTEGER NOT NULL DEFAULT 0,
    garantia_costo    NUMERIC(10,2) NOT NULL DEFAULT 0,
    -- promoción aplicada a la línea (descuento total de la línea)
    promocion_id      INTEGER REFERENCES promociones(id) ON DELETE SET NULL,
    descuento         NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (descuento >= 0)
);

-- ---------------------------------------------------------
-- PAGOS (Etapa 4 · procesos de pago): un pedido tiene un pago.
-- La fila la crea y la mantiene el trigger trg_pedido_pago a
-- partir del pedido (método, monto y estado), así nunca se
-- desajusta con lo que se ve en Pedidos / Órdenes.
-- ---------------------------------------------------------
CREATE TABLE pagos (
    id           SERIAL PRIMARY KEY,
    pedido_id    INTEGER NOT NULL UNIQUE REFERENCES pedidos(id) ON DELETE CASCADE,
    monto        NUMERIC(12,2) NOT NULL CHECK (monto >= 0),
    metodo_pago  VARCHAR(14) NOT NULL
                  CHECK (metodo_pago IN ('tarjeta','paypal','spei','tienda','monedero','efectivo','transferencia')),
    descripcion  VARCHAR(80),       -- p. ej. "Tarjeta Visa ****4821"
    estado       VARCHAR(12) NOT NULL DEFAULT 'pendiente'
                  CHECK (estado IN ('pendiente','pagado','cancelado','reembolsado')),
    referencia   VARCHAR(40),
    fecha        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,   -- cuándo se generó
    fecha_pago   TIMESTAMP                              -- cuándo se cobró
);
CREATE INDEX idx_pagos_estado ON pagos(estado);

-- ---------------------------------------------------------
-- GARANTÍAS EXTENDIDAS
--   Se genera un certificado por línea de pedido que contrató
--   garantía. `codigo` es lo que el cliente presenta para validarla.
-- ---------------------------------------------------------
CREATE TABLE garantias (
    id                 SERIAL PRIMARY KEY,
    folio              VARCHAR(20) UNIQUE NOT NULL,     -- GAR-100001
    codigo             VARCHAR(24) UNIQUE NOT NULL,     -- para validar
    pedido_id          INTEGER REFERENCES pedidos(id) ON DELETE CASCADE,
    pedido_item_id     INTEGER REFERENCES pedido_items(id) ON DELETE CASCADE,
    cliente_id         INTEGER REFERENCES clientes(id) ON DELETE CASCADE,
    producto_id        INTEGER REFERENCES productos(id) ON DELETE SET NULL,
    plan               VARCHAR(40) NOT NULL,
    meses              INTEGER NOT NULL,
    costo              NUMERIC(10,2) NOT NULL,
    inicio             DATE NOT NULL,
    vence              DATE NOT NULL,
    estado             VARCHAR(12) NOT NULL DEFAULT 'activa'
                        CHECK (estado IN ('activa','usada','vencida','cancelada')),
    reclamo_fecha      TIMESTAMP,
    reclamo_desc       TEXT,
    resuelto_por       INTEGER REFERENCES usuarios(id),
    resuelto_fecha     TIMESTAMP,
    resuelto_nota      TEXT,
    fecha_creacion     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_garantias_cliente ON garantias(cliente_id);
CREATE INDEX idx_garantias_estado ON garantias(estado);

-- ---------------------------------------------------------
-- MOVIMIENTOS DE INVENTARIO
-- ---------------------------------------------------------
CREATE TABLE movimientos_inventario (
    id           SERIAL PRIMARY KEY,
    producto_id  INTEGER REFERENCES productos(id) ON DELETE SET NULL,
    tipo         VARCHAR(20) NOT NULL DEFAULT 'entrada' CHECK (tipo IN ('entrada','salida')),
    cantidad     INTEGER NOT NULL,
    motivo       TEXT,
    -- quién generó el movimiento (null = lo disparó el sistema: venta,
    -- cancelación del cliente, recepción de una orden de compra, etc.)
    usuario_id   INTEGER REFERENCES usuarios(id),
    fecha        TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------
-- ÓRDENES DE COMPRA (reposición hacia proveedores, distinto de
-- los pedidos de venta a clientes): el otro lado del punto de
-- reorden — cuando el stock está bajo, se genera una orden, el
-- proveedor la surte y al recibirla el stock sube solo.
-- ---------------------------------------------------------
CREATE TABLE ordenes_compra (
    id             SERIAL PRIMARY KEY,
    folio          VARCHAR(20) UNIQUE NOT NULL,
    proveedor_id   INTEGER REFERENCES proveedores(id),
    producto_id    INTEGER REFERENCES productos(id),
    cantidad       INTEGER NOT NULL CHECK (cantidad > 0),
    estado         VARCHAR(20) NOT NULL DEFAULT 'pendiente'
                   CHECK (estado IN ('pendiente','en_proceso','recibido','cancelado')),
    notas          TEXT,
    usuario_id     INTEGER REFERENCES usuarios(id),
    fecha_creacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    -- cuándo se espera que llegue (hoy + días de entrega del proveedor);
    -- el reabasto automático lo surte solo al llegar esta fecha.
    fecha_estimada DATE,
    fecha_recibido TIMESTAMP
);
CREATE INDEX idx_ordenes_compra_proveedor ON ordenes_compra(proveedor_id);

-- Configuración del reabasto automático (pantalla Pedidos del SCM):
--   reabasto_automatico = 'si' | 'no'
--   entrega             = 'fecha' (según el proveedor) | 'inmediata'
CREATE TABLE config_scm (
    clave  VARCHAR(40) PRIMARY KEY,
    valor  VARCHAR(40) NOT NULL
);
CREATE INDEX idx_ordenes_compra_producto ON ordenes_compra(producto_id);

-- ---------------------------------------------------------
-- ERP (Etapa 3)
-- Las órdenes de clientes del ERP son filas de "pedidos" con
-- origen = 'erp' (el ERP integra, no duplica). Estas tablas guardan
-- lo propio del ERP:
-- ---------------------------------------------------------

-- Estado / nivel de implementación del ERP (una sola fila, id = 1).
--   modo 'auto'   -> el nivel se calcula con los datos reales (checklist)
--   modo 'manual' -> el administrador fijó el nivel a mano (PUT /erp/estado)
CREATE TABLE estado_erp (
    id             INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    modo           VARCHAR(10) NOT NULL DEFAULT 'auto' CHECK (modo IN ('auto','manual')),
    nivel          VARCHAR(15) NOT NULL DEFAULT 'basico'
                    CHECK (nivel IN ('basico','integrado','automatizado','optimizado')),
    nota           VARCHAR(300),
    usuario_id     INTEGER REFERENCES usuarios(id),
    actualizado    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Procesos internos: bitácora de cada paso automático o manual que
-- vive una orden (crear orden, validar stock, actualizar inventario,
-- reabasto, historial, pago, envío, cancelación...).
CREATE TABLE procesos_erp (
    id           SERIAL PRIMARY KEY,
    pedido_id    INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
    paso         VARCHAR(30) NOT NULL,
    descripcion  VARCHAR(300) NOT NULL,
    automatico   BOOLEAN NOT NULL DEFAULT TRUE,
    usuario_id   INTEGER REFERENCES usuarios(id),
    fecha        TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_procesos_erp_pedido ON procesos_erp(pedido_id);

-- Reportes ERP guardados: foto de los indicadores de un periodo para
-- consultarla después aunque los datos cambien.
CREATE TABLE reportes_erp (
    id           SERIAL PRIMARY KEY,
    nombre       VARCHAR(120) NOT NULL,
    desde        DATE,
    hasta        DATE,
    datos        JSONB NOT NULL,
    usuario_id   INTEGER REFERENCES usuarios(id),
    fecha        TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Recursos de la empresa que NO viven en otra tabla: equipo, vehículos,
-- instalaciones y presupuestos. Los recursos humanos (usuarios), los
-- materiales (inventario) y los financieros (ventas y compras) se leen
-- de sus propias tablas en GET /erp/recursos: el ERP integra, no duplica.
CREATE TABLE recursos_erp (
    id              SERIAL PRIMARY KEY,
    nombre          VARCHAR(120) NOT NULL,
    tipo            VARCHAR(15) NOT NULL
                     CHECK (tipo IN ('equipo','vehiculo','instalacion','presupuesto')),
    area            VARCHAR(15) NOT NULL DEFAULT 'administracion'
                     CHECK (area IN ('administracion','ventas','logistica')),
    descripcion     VARCHAR(300),
    cantidad        INTEGER NOT NULL DEFAULT 1 CHECK (cantidad >= 0),
    valor           DECIMAL(12,2) NOT NULL DEFAULT 0 CHECK (valor >= 0),  -- costo / monto asignado
    estado          VARCHAR(15) NOT NULL DEFAULT 'disponible'
                     CHECK (estado IN ('disponible','en_uso','mantenimiento','baja')),
    responsable_id  INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    fecha_registro  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------
-- CHATBOT: historial de consultas de recomendación
-- (permite ver en el admin qué está buscando la gente:
--  presupuesto, uso, y si hubo stock para recomendar)
-- ---------------------------------------------------------
CREATE TABLE chatbot_consultas (
    id              SERIAL PRIMARY KEY,
    cliente_id      INTEGER REFERENCES clientes(id),
    presupuesto     NUMERIC(10,2),
    uso             VARCHAR(30),
    categoria       VARCHAR(50),
    mensaje         TEXT,
    productos_sugeridos INTEGER[],
    fecha           TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------
-- DIRECCIONES guardadas del cliente (para el checkout)
-- ---------------------------------------------------------
CREATE TABLE direcciones (
    id             SERIAL PRIMARY KEY,
    cliente_id     INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    alias          VARCHAR(50),            -- "Casa", "Oficina"
    destinatario   VARCHAR(150),
    calle          VARCHAR(200) NOT NULL,
    numero         VARCHAR(20),            -- exterior e interior: "102 int. 4"
    colonia        VARCHAR(100),
    ciudad         VARCHAR(100),
    estado         VARCHAR(100),
    codigo_postal  VARCHAR(15),
    telefono       VARCHAR(30),
    referencias    TEXT,
    predeterminada BOOLEAN DEFAULT FALSE,
    fecha          TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_direcciones_cliente ON direcciones(cliente_id);

-- ---------------------------------------------------------
-- MÉTODOS DE PAGO DEL CLIENTE
--   Nunca se guarda el número completo ni el CVV: solo la
--   marca, los últimos 4 dígitos y la fecha de expiración.
-- ---------------------------------------------------------
CREATE TABLE metodos_pago (
    id             SERIAL PRIMARY KEY,
    cliente_id     INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    tipo           VARCHAR(15) NOT NULL DEFAULT 'tarjeta'
                    CHECK (tipo IN ('tarjeta','transferencia','efectivo')),
    marca          VARCHAR(20),            -- visa / mastercard / amex / otra
    ultimos4       VARCHAR(4),
    titular        VARCHAR(120),
    expira_mes     INTEGER CHECK (expira_mes BETWEEN 1 AND 12),
    expira_anio    INTEGER,
    predeterminada BOOLEAN DEFAULT FALSE,
    fecha          TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_metodos_pago_cliente ON metodos_pago(cliente_id);

-- ---------------------------------------------------------
-- FAVORITOS / lista de deseos
-- ---------------------------------------------------------
CREATE TABLE favoritos (
    id           SERIAL PRIMARY KEY,
    cliente_id   INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    producto_id  INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
    fecha        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    -- avisos por correo: último precio avisado y si estaba agotado
    precio_aviso  NUMERIC(12,2),
    agotado_aviso BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (cliente_id, producto_id)
);

CREATE INDEX idx_favoritos_cliente ON favoritos(cliente_id);

-- ---------------------------------------------------------
-- RECOMPENSAS: historial de puntos (Club Kozmok)
-- Se ganan al confirmar un pedido y se pueden canjear como
-- descuento en el siguiente. 100 puntos = $10.
-- ---------------------------------------------------------
CREATE TABLE movimientos_puntos (
    id          SERIAL PRIMARY KEY,
    cliente_id  INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    tipo        VARCHAR(12) NOT NULL CHECK (tipo IN ('ganado','canjeado','ajuste')),
    puntos      INTEGER NOT NULL,          -- + al ganar, - al canjear
    motivo      TEXT,
    pedido_id   INTEGER REFERENCES pedidos(id) ON DELETE SET NULL,
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_movpuntos_cliente ON movimientos_puntos(cliente_id);

-- ---------------------------------------------------------
-- RESEÑAS de producto (el CRM las muestra como "Evaluaciones")
-- ---------------------------------------------------------
CREATE TABLE resenas (
    id           SERIAL PRIMARY KEY,
    cliente_id   INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    producto_id  INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
    calificacion INTEGER NOT NULL CHECK (calificacion BETWEEN 1 AND 5),
    comentario   TEXT,
    fecha        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (cliente_id, producto_id)
);
CREATE INDEX idx_resenas_producto ON resenas(producto_id);
CREATE INDEX idx_resenas_cliente  ON resenas(cliente_id);

-- ---------------------------------------------------------
-- TICKETS DE SOPORTE (cliente <-> equipo, con hilo de mensajes)
-- ---------------------------------------------------------
CREATE TABLE tickets (
    id                  SERIAL PRIMARY KEY,
    folio               VARCHAR(20) UNIQUE NOT NULL,
    cliente_id          INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    asunto              VARCHAR(160) NOT NULL,
    categoria           VARCHAR(40) NOT NULL DEFAULT 'general',
    prioridad           VARCHAR(10) NOT NULL DEFAULT 'media' CHECK (prioridad IN ('baja','media','alta')),
    estado              VARCHAR(15) NOT NULL DEFAULT 'abierto'
                         CHECK (estado IN ('abierto','en_proceso','resuelto','cerrado')),
    pedido_id           INTEGER REFERENCES pedidos(id) ON DELETE SET NULL,
    asignado_a          INTEGER REFERENCES usuarios(id),
    -- Atención a clientes (Etapa 4): el mensaje inicial y la última
    -- respuesta del equipo quedan en el ticket además de en el hilo.
    mensaje             TEXT,
    respuesta           TEXT,
    fecha_respuesta     TIMESTAMP,
    navegador           VARCHAR(80),     -- del User-Agent de quien lo abrió
    dispositivo         VARCHAR(60),
    ticket_origen_id    INTEGER REFERENCES tickets(id) ON DELETE SET NULL,  -- seguimiento de otro ticket
    confirmacion        VARCHAR(12) CHECK (confirmacion IN ('resuelto','no_resuelto')),  -- "¿Quedó resuelto?"
    fecha_confirmacion  TIMESTAMP,
    fecha_creacion      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_tickets_cliente ON tickets(cliente_id);
CREATE INDEX idx_tickets_estado  ON tickets(estado);

CREATE TABLE ticket_mensajes (
    id          SERIAL PRIMARY KEY,
    ticket_id   INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    autor       VARCHAR(10) NOT NULL CHECK (autor IN ('cliente','equipo')),
    usuario_id  INTEGER REFERENCES usuarios(id),
    mensaje     TEXT NOT NULL,
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_ticketmsg_ticket ON ticket_mensajes(ticket_id);
-- Fotos de los mensajes de un ticket (evidencia de un producto dañado…)
-- Errores del servidor con el folio que vio el usuario (Soporte lo busca).
CREATE TABLE errores_servidor (
    id          SERIAL PRIMARY KEY,
    folio       VARCHAR(12) NOT NULL,
    metodo      VARCHAR(8),
    ruta        VARCHAR(200),          -- sin lo que va después del "?"
    mensaje     VARCHAR(300),
    usuario_id  INTEGER,
    cliente_id  INTEGER,
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_errores_folio ON errores_servidor(folio);
CREATE INDEX idx_errores_fecha ON errores_servidor(fecha DESC);

-- Solicitudes de seguimiento: el cliente pide seguimiento de un ticket
-- resuelto o cerrado y Soporte lo aprueba (crea el ticket ligado) o lo
-- rechaza con un motivo.
CREATE TABLE seguimiento_solicitudes (
    id              SERIAL PRIMARY KEY,
    ticket_id       INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    cliente_id      INTEGER REFERENCES clientes(id) ON DELETE CASCADE,
    mensaje_id      INTEGER REFERENCES ticket_mensajes(id) ON DELETE SET NULL,
    mensaje         TEXT NOT NULL,
    estado          VARCHAR(10) NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','aprobada','rechazada')),
    motivo          TEXT,
    usuario_id      INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    ticket_nuevo_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
    fecha           TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    fecha_resuelta  TIMESTAMP
);
CREATE INDEX idx_seg_sol_ticket ON seguimiento_solicitudes(ticket_id);

CREATE TABLE ticket_adjuntos (
    id          SERIAL PRIMARY KEY,
    ticket_id   INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    mensaje_id  INTEGER REFERENCES ticket_mensajes(id) ON DELETE CASCADE,
    nombre      VARCHAR(80),
    tipo        VARCHAR(20) NOT NULL,
    datos       TEXT NOT NULL,
    tamano      INTEGER,
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_ticket_adjuntos ON ticket_adjuntos(ticket_id);

-- ---------------------------------------------------------
-- Cupones de descuento de cada cliente ("Mis cupones"): el de bienvenida
-- (uno por cliente, al confirmar su correo) y los que da Soporte. Se aplican
-- en el checkout; el pedido guarda cuál y cuánto descontó (si se cancela,
-- el cupón vuelve a quedar disponible). Ver cupones.js.
-- ---------------------------------------------------------
CREATE TABLE cupon_lotes (                  -- envíos a varios clientes a la vez
    id          SERIAL PRIMARY KEY,
    nombre      VARCHAR(160) NOT NULL,
    modo        VARCHAR(12) NOT NULL,
    criterios   JSONB,
    resumen     VARCHAR(400),
    total       INTEGER NOT NULL DEFAULT 0,
    usuario_id  INTEGER REFERENCES usuarios(id),
    motivo      VARCHAR(300),
    fecha       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE cupones (
    id          SERIAL PRIMARY KEY,
    codigo      VARCHAR(20) UNIQUE NOT NULL,
    cliente_id  INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    origen      VARCHAR(20) NOT NULL DEFAULT 'bienvenida',
    descripcion VARCHAR(160),
    tipo        VARCHAR(12) NOT NULL CHECK (tipo IN ('porcentaje','monto')),
    valor       NUMERIC(10,2) NOT NULL CHECK (valor > 0),
    tope        NUMERIC(10,2) NOT NULL DEFAULT 0,
    minimo      NUMERIC(10,2) NOT NULL DEFAULT 0,
    vence       TIMESTAMP,
    estado      VARCHAR(12) NOT NULL DEFAULT 'disponible' CHECK (estado IN ('disponible','usado','cancelado')),
    pedido_id   INTEGER REFERENCES pedidos(id) ON DELETE SET NULL,
    fecha_uso   TIMESTAMP,
    usuario_id  INTEGER REFERENCES usuarios(id),
    motivo      VARCHAR(300),
    lote_id     INTEGER REFERENCES cupon_lotes(id) ON DELETE SET NULL,
    fecha       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_cupones_cliente ON cupones(cliente_id);
CREATE INDEX idx_cupones_lote ON cupones(lote_id);
CREATE UNIQUE INDEX uq_cupon_bienvenida ON cupones(cliente_id) WHERE origen = 'bienvenida';
ALTER TABLE pedidos ADD COLUMN cupon_id INTEGER REFERENCES cupones(id) ON DELETE SET NULL;
ALTER TABLE pedidos ADD COLUMN descuento_cupon NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE tickets ADD COLUMN cupon_id INTEGER REFERENCES cupones(id) ON DELETE SET NULL;

-- ---------------------------------------------------------
-- MONEDERO ELECTRÓNICO (Etapa 4): saldo en pesos del cliente.
-- Se recarga (tarjeta, PayPal o transferencia) y se usa para
-- pagar. Cada cargo o abono queda en movimientos_monedero con el
-- saldo que dejó. El saldo nunca puede quedar negativo.
-- ---------------------------------------------------------
CREATE TABLE monederos (
    id                  SERIAL PRIMARY KEY,
    cliente_id          INTEGER NOT NULL UNIQUE REFERENCES clientes(id) ON DELETE CASCADE,
    saldo               NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (saldo >= 0),
    estado              VARCHAR(10) NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo','bloqueado')),
    fecha_creacion      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE movimientos_monedero (
    id                SERIAL PRIMARY KEY,
    monedero_id       INTEGER NOT NULL REFERENCES monederos(id) ON DELETE CASCADE,
    -- recarga (+), compra (-), reembolso (+, al cancelar), ajuste (+/- del admin)
    tipo              VARCHAR(10) NOT NULL CHECK (tipo IN ('recarga','compra','reembolso','ajuste')),
    monto             NUMERIC(12,2) NOT NULL CHECK (monto <> 0),
    saldo_resultante  NUMERIC(12,2),
    concepto          VARCHAR(200),
    metodo            VARCHAR(14) CHECK (metodo IS NULL OR metodo IN ('tarjeta','paypal','transferencia')),
    referencia        VARCHAR(40),
    -- una recarga por transferencia queda pendiente hasta que el equipo la confirma
    estado            VARCHAR(10) NOT NULL DEFAULT 'aplicado' CHECK (estado IN ('aplicado','pendiente','cancelado')),
    pedido_id         INTEGER REFERENCES pedidos(id) ON DELETE SET NULL,
    usuario_id        INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    fecha             TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_movmonedero_monedero ON movimientos_monedero(monedero_id);
CREATE INDEX idx_movmonedero_fecha ON movimientos_monedero(fecha);

-- =========================================================
-- SEGURIDAD (Etapa 5)
-- =========================================================

-- Sesiones abiertas (tienda y equipo interno). En la cookie solo viaja
-- un token aleatorio de 256 bits; aquí se guarda su hash SHA-256, así
-- que ni con una copia de la base se pueden usar las sesiones. Cada
-- sesión vence, se puede revocar (logout, cambio de contraseña, robo)
-- y queda atada a la huella del navegador que la abrió.
CREATE TABLE sesiones (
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
    recordar          BOOLEAN NOT NULL DEFAULT FALSE,  -- "Mantener sesión iniciada"
    metodo            VARCHAR(40),                     -- cómo se abrió: contraseña, dos pasos, QR…
    CONSTRAINT sesiones_dueno_check CHECK (
        (tipo = 'cliente' AND cliente_id IS NOT NULL AND usuario_id IS NULL) OR
        (tipo = 'usuario' AND usuario_id IS NOT NULL AND cliente_id IS NULL))
);
CREATE INDEX idx_sesiones_cliente ON sesiones(cliente_id);
CREATE INDEX idx_sesiones_usuario ON sesiones(usuario_id);

-- Cada intento de inicio de sesión (bueno o malo): base para detectar
-- fuerza bruta y relleno de credenciales.
CREATE TABLE intentos_login (
    id          SERIAL PRIMARY KEY,
    tipo        VARCHAR(10) NOT NULL CHECK (tipo IN ('cliente','usuario')),
    correo      VARCHAR(150),
    ip          VARCHAR(64),
    user_agent  VARCHAR(300),
    exito       BOOLEAN NOT NULL,
    motivo      VARCHAR(60),
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_intentos_correo ON intentos_login(tipo, correo, fecha DESC);
CREATE INDEX idx_intentos_ip     ON intentos_login(ip, fecha DESC);

-- Bloqueos temporales: de una IP (demasiados intentos fallidos desde ahí)
-- o de una cuenta (demasiadas contraseñas equivocadas seguidas).
CREATE TABLE bloqueos (
    id             SERIAL PRIMARY KEY,
    tipo           VARCHAR(10) NOT NULL CHECK (tipo IN ('ip','cuenta')),
    valor          VARCHAR(170) NOT NULL,      -- la IP, o "cliente:correo" / "usuario:correo"
    motivo         VARCHAR(200),
    hasta          TIMESTAMP NOT NULL,
    creado         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    levantado      TIMESTAMP,
    levantado_por  INTEGER REFERENCES usuarios(id) ON DELETE SET NULL
);
CREATE INDEX idx_bloqueos_valor ON bloqueos(tipo, valor, hasta);

-- Bitácora de seguridad: ataques detectados y acciones sensibles.
CREATE TABLE eventos_seguridad (
    id          SERIAL PRIMARY KEY,
    tipo        VARCHAR(30) NOT NULL,          -- inyeccion_sql, xss, fuerza_bruta, sesion_robada, ...
    severidad   VARCHAR(8) NOT NULL DEFAULT 'media' CHECK (severidad IN ('info','baja','media','alta')),
    ip          VARCHAR(64),
    user_agent  VARCHAR(300),
    metodo      VARCHAR(8),
    ruta        VARCHAR(200),
    detalle     VARCHAR(500),
    cliente_id  INTEGER REFERENCES clientes(id) ON DELETE SET NULL,
    usuario_id  INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    datos       JSONB,                          -- detalles: petición, sesión, navegador, veredicto
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_eventos_fecha ON eventos_seguridad(fecha DESC);

-- Recuperación de contraseña: enlace de un solo uso que vence en 30 min.
-- Igual que en las sesiones, solo se guarda el hash del token.
CREATE TABLE recuperaciones (
    id          SERIAL PRIMARY KEY,
    cliente_id  INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    token_hash  CHAR(64) UNIQUE NOT NULL,
    expira      TIMESTAMP NOT NULL,
    usado       TIMESTAMP,
    ip          VARCHAR(64),
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Correos que envía el sistema (bienvenida, recuperación de contraseña,
-- aviso de cambio de contraseña). Todos se guardan aquí y se ven en el
-- panel (Cuenta → Seguridad → Correos enviados); con una cuenta de Gmail
-- en el .env (SMTP_USUARIO / SMTP_PASSWORD) además se envían de verdad.
-- Notificaciones del equipo del panel (campana y correo; ver notificaciones.js).
-- notif_cursor guarda hasta qué registro se revisó cada fuente y notif_stock
-- qué productos ya se avisaron como críticos o agotados.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS notif_prefs JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE TABLE notificaciones (
    id          BIGSERIAL PRIMARY KEY,
    usuario_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    categoria   VARCHAR(20) NOT NULL,
    titulo      VARCHAR(160) NOT NULL,
    cuerpo      VARCHAR(400),
    url         VARCHAR(200),
    leida       BOOLEAN NOT NULL DEFAULT FALSE,
    fecha       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_notif_usuario ON notificaciones(usuario_id, leida, id DESC);
CREATE TABLE notif_cursor (fuente VARCHAR(30) PRIMARY KEY, ultimo_id BIGINT NOT NULL DEFAULT 0);
CREATE TABLE notif_stock (producto_id INTEGER PRIMARY KEY, agotado BOOLEAN NOT NULL DEFAULT FALSE);

CREATE TABLE correos_salida (
    id          SERIAL PRIMARY KEY,
    para        VARCHAR(150) NOT NULL,
    asunto      VARCHAR(200) NOT NULL,
    cuerpo      TEXT NOT NULL,
    html        TEXT,                          -- versión con diseño (Gmail)
    tipo        VARCHAR(20) NOT NULL DEFAULT 'general',
    cliente_id  INTEGER REFERENCES clientes(id) ON DELETE SET NULL,
    pedido_id   INTEGER REFERENCES pedidos(id) ON DELETE SET NULL,
    -- pendiente -> enviado | error (tras 3 intentos); sin_smtp = no hay
    -- cuenta de Gmail configurada y solo se guarda.
    estado      VARCHAR(12) NOT NULL DEFAULT 'pendiente',
    intentos    INTEGER NOT NULL DEFAULT 0,
    error       VARCHAR(300),
    enviado     TIMESTAMP,
    fecha       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- =========================================================
-- TRIGGER: actualizar fecha_actualizacion automáticamente
-- =========================================================
CREATE OR REPLACE FUNCTION actualizar_fecha() RETURNS TRIGGER AS $$
BEGIN
    NEW.fecha_actualizacion = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_productos_fecha BEFORE UPDATE ON productos
    FOR EACH ROW EXECUTE FUNCTION actualizar_fecha();
CREATE TRIGGER trg_clientes_fecha BEFORE UPDATE ON clientes
    FOR EACH ROW EXECUTE FUNCTION actualizar_fecha();
CREATE TRIGGER trg_pedidos_fecha BEFORE UPDATE ON pedidos
    FOR EACH ROW EXECUTE FUNCTION actualizar_fecha();
CREATE TRIGGER trg_usuarios_fecha BEFORE UPDATE ON usuarios
    FOR EACH ROW EXECUTE FUNCTION actualizar_fecha();
CREATE TRIGGER trg_tickets_fecha BEFORE UPDATE ON tickets
    FOR EACH ROW EXECUTE FUNCTION actualizar_fecha();
CREATE TRIGGER trg_carrito_fecha BEFORE UPDATE ON carrito
    FOR EACH ROW EXECUTE FUNCTION actualizar_fecha();
CREATE TRIGGER trg_impuestos_fecha BEFORE UPDATE ON impuestos
    FOR EACH ROW EXECUTE FUNCTION actualizar_fecha();
CREATE TRIGGER trg_monederos_fecha BEFORE UPDATE ON monederos
    FOR EACH ROW EXECUTE FUNCTION actualizar_fecha();

-- =========================================================
-- TRIGGER: cada cliente nuevo nace con su monedero (saldo 0)
-- =========================================================
CREATE OR REPLACE FUNCTION crear_monedero_cliente() RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO monederos (cliente_id) VALUES (NEW.id) ON CONFLICT (cliente_id) DO NOTHING;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_cliente_monedero AFTER INSERT ON clientes
    FOR EACH ROW EXECUTE FUNCTION crear_monedero_cliente();

-- =========================================================
-- TRIGGER: mantener el pago (tabla pagos) de cada pedido
--   pedido pagado            -> pago 'pagado'
--   pago pendiente           -> pago 'pendiente'
--   pedido cancelado sin pago-> pago 'cancelado'
--   pedido cancelado ya pagado -> pago 'reembolsado'
-- =========================================================
CREATE OR REPLACE FUNCTION sincronizar_pago() RETURNS TRIGGER AS $$
DECLARE
    v_tipo   VARCHAR(14);
    v_estado VARCHAR(12);
BEGIN
    v_tipo := COALESCE(NEW.metodo_tipo, CASE
        WHEN NEW.metodo_pago ILIKE '%monedero%'      THEN 'monedero'
        WHEN NEW.metodo_pago ILIKE '%paypal%'        THEN 'paypal'
        WHEN NEW.metodo_pago ILIKE '%spei%'          THEN 'spei'
        WHEN NEW.metodo_pago ILIKE '%tienda%'        THEN 'tienda'
        WHEN NEW.metodo_pago ILIKE 'efectivo%'       THEN 'efectivo'
        WHEN NEW.metodo_pago ILIKE '%transferencia%' THEN 'transferencia'
        ELSE 'tarjeta' END);
    v_estado := CASE
        WHEN NEW.estado = 'cancelado' AND NEW.pago_estado = 'pagado' THEN 'reembolsado'
        WHEN NEW.estado = 'cancelado'    THEN 'cancelado'
        WHEN NEW.pago_estado = 'pagado'  THEN 'pagado'
        ELSE 'pendiente' END;
    INSERT INTO pagos (pedido_id, monto, metodo_pago, descripcion, estado, referencia, fecha, fecha_pago)
    VALUES (NEW.id, NEW.total, v_tipo, LEFT(NEW.metodo_pago, 80), v_estado, NEW.pago_referencia,
            COALESCE(NEW.fecha_pedido, CURRENT_TIMESTAMP),
            CASE WHEN NEW.pago_estado = 'pagado' THEN COALESCE(NEW.fecha_confirmacion, NEW.fecha_pedido, CURRENT_TIMESTAMP) END)
    ON CONFLICT (pedido_id) DO UPDATE SET
        monto       = EXCLUDED.monto,
        metodo_pago = EXCLUDED.metodo_pago,
        descripcion = EXCLUDED.descripcion,
        estado      = EXCLUDED.estado,
        referencia  = EXCLUDED.referencia,
        fecha_pago  = CASE WHEN NEW.pago_estado = 'pagado'
                           THEN COALESCE(pagos.fecha_pago, CURRENT_TIMESTAMP) ELSE NULL END;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_pedido_pago
    AFTER INSERT OR UPDATE OF estado, pago_estado, total, metodo_pago, metodo_tipo, pago_referencia ON pedidos
    FOR EACH ROW EXECUTE FUNCTION sincronizar_pago();

-- Avisos para el cliente dentro de su cuenta (campana de la tienda).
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

-- La bandeja real de un correo (Gmail ignora puntos y "+algo"): no se crean
-- dos cuentas con la misma bandeja.
CREATE OR REPLACE FUNCTION fn_bandeja_correo(c TEXT) RETURNS TEXT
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
CREATE INDEX IF NOT EXISTS idx_clientes_bandeja ON clientes (fn_bandeja_correo(correo));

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


-- =========================================================
-- TRIGGER: mantener metricas_clientes al registrar interacción
-- =========================================================
CREATE OR REPLACE FUNCTION actualizar_metricas_interaccion() RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO metricas_clientes (cliente_id, total_interacciones, ultima_interaccion, dias_sin_contacto)
    VALUES (NEW.cliente_id, 1, NEW.fecha, 0)
    ON CONFLICT (cliente_id) DO UPDATE
        SET total_interacciones = metricas_clientes.total_interacciones + 1,
            ultima_interaccion  = NEW.fecha,
            dias_sin_contacto   = 0;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_interaccion_metricas AFTER INSERT ON interacciones
    FOR EACH ROW EXECUTE FUNCTION actualizar_metricas_interaccion();

-- =========================================================
-- TRIGGER: mantener metricas_clientes al confirmar un pedido
-- =========================================================
CREATE OR REPLACE FUNCTION actualizar_metricas_compra() RETURNS TRIGGER AS $$
BEGIN
    -- Solo cuenta la PRIMERA vez que el pedido entra a un estado "pagado".
    -- Así los cambios de estado posteriores (confirmado -> enviado -> ...)
    -- no vuelven a sumar. Los pedidos creados por la tienda ya nacen
    -- 'confirmado' y actualizan métricas desde server.js (INSERT no dispara
    -- este trigger AFTER UPDATE).
    IF NEW.estado IN ('confirmado','procesando','enviado','entregado')
       AND (OLD.estado IS NULL OR OLD.estado NOT IN ('confirmado','procesando','enviado','entregado')) THEN
        INSERT INTO metricas_clientes (cliente_id, total_compras, valor_total_compras, ticket_promedio)
        VALUES (NEW.cliente_id, 1, NEW.total, NEW.total)
        ON CONFLICT (cliente_id) DO UPDATE
            SET total_compras       = metricas_clientes.total_compras + 1,
                valor_total_compras = metricas_clientes.valor_total_compras + NEW.total,
                ticket_promedio     = (metricas_clientes.valor_total_compras + NEW.total)
                                      / (metricas_clientes.total_compras + 1);
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_pedido_metricas AFTER UPDATE ON pedidos
    FOR EACH ROW EXECUTE FUNCTION actualizar_metricas_compra();


-- =========================================================
-- 2. DATOS DE EJEMPLO
-- =========================================================

-- El front asigna un ícono SVG por nombre de categoría (icons.js); la
-- columna 'icono' se deja vacía.
INSERT INTO categorias (nombre, icono) VALUES
 ('Laptops', ''),
 ('PC de Escritorio', ''),
 ('Componentes', ''),
 ('Periféricos', ''),
 ('Monitores', ''),
 ('Accesorios', '');

-- Usuario interno inicial: solo el administrador. La contraseña se hashea
-- aquí mismo con bcrypt (pgcrypto) y queda marcada como "por cambiar": al
-- entrar por primera vez el panel pide una nueva. El resto del equipo se da
-- de alta desde el panel.
--   admin@kozmok.mx  ->  Admin#KZ2026
INSERT INTO usuarios (nombre, email, password_hash, telefono, rol, activo, cambiar_password) VALUES
 ('Administrador', 'admin@kozmok.mx', crypt('Admin#KZ2026', gen_salt('bf', 10)), NULL, 'admin', true, true),
 ('Laura Méndez',  'laura.ventas@kozmok.mx', crypt('Ventas#KZ2026', gen_salt('bf', 10)), NULL, 'ventas', true, true),
 ('Paola Nieto',   'paola.logistica@kozmok.mx', crypt('Logistica#KZ2026', gen_salt('bf', 10)), NULL, 'logistica', true, true),
 ('Sofía Ramírez', 'sofia.soporte@kozmok.mx', crypt('Soporte#KZ2026', gen_salt('bf', 10)), NULL, 'soporte', true, true);

INSERT INTO estado_erp (id, modo, nivel) VALUES (1, 'auto', 'basico');

INSERT INTO recursos_erp (nombre, tipo, area, descripcion, cantidad, valor, estado, responsable_id) VALUES
 ('Camioneta de reparto Nissan NV200', 'vehiculo',    'logistica',      'Entregas locales en CDMX y área metropolitana', 1, 385000.00, 'en_uso',       1),
 ('Almacén principal Iztapalapa',      'instalacion', 'logistica',      'Bodega de 220 m² con racks y zona de recepción', 1, 28000.00, 'en_uso',        1),
 ('Terminal punto de venta',           'equipo',      'ventas',         'Terminal bancaria para cobro con tarjeta en mostrador', 2, 4200.00, 'disponible', 1),
 ('Laptops del equipo de ventas',      'equipo',      'ventas',         'Equipos para captura de órdenes y seguimiento CRM', 3, 54000.00, 'en_uso',     1),
 ('Lector de código de barras',        'equipo',      'logistica',      'Escaneo de entradas y salidas de inventario', 2, 1800.00, 'mantenimiento',     1),
 ('Presupuesto de reabasto trimestral','presupuesto', 'logistica',      'Monto asignado para pedidos de reposición a proveedores', 1, 250000.00, 'disponible', 1),
 ('Presupuesto de marketing',          'presupuesto', 'ventas',         'Campañas y promociones del trimestre', 1, 60000.00, 'disponible',          1),
 ('Servidor y hosting de la tienda',   'equipo',      'administracion', 'Infraestructura del sistema (CRM, SCM y ERP)', 1, 3500.00, 'en_uso',         1);

INSERT INTO proveedores (nombre, contacto, email, telefono, direccion, tiempo_entrega_dias) VALUES
 ('DistriTech MX', 'Marco Aurelio', 'ventas@distritech.mx', '555-100-2000', 'Av. Insurgentes Sur 1500, CDMX', 5),
 ('CompuMayoreo', 'Ana Ibarra', 'contacto@compumayoreo.mx', '555-100-3000', 'Av. Vallarta 3200, Guadalajara, Jal.', 3),
 ('ImportPC', 'Jorge Salinas', 'jorge@importpc.mx', '555-100-4000', 'Blvd. Díaz Ordaz 410, Monterrey, N.L.', 12);

-- ---------------------------------------------------------
-- PRODUCTOS: laptops, PCs, componentes y periféricos reales
-- ---------------------------------------------------------
INSERT INTO productos
 (nombre, descripcion, categoria_id, marca, precio, stock, stock_minimo,
  procesador, ram_gb, almacenamiento, tarjeta_grafica, pantalla,
  uso_recomendado, imagen_url, proveedor_id, activo, restock)
VALUES
 ('Laptop ThinkPad E14', 'Laptop empresarial ligera, ideal para oficina y productividad diaria.',
  1, 'Lenovo', 14999.00, 18, 5, 'Intel Core i5-1335U', 16, '512GB SSD NVMe', 'Intel Iris Xe (integrada)', '14" FHD IPS',
  '{oficina,estudiante,programacion}', NULL, 1, true, 'push'),

 ('Laptop Gamer Legion 5', 'Laptop gamer con gráficos dedicados para juegos AAA a alta tasa de refresco.',
  1, 'Lenovo', 27999.00, 9, 4, 'AMD Ryzen 7 7735HS', 16, '1TB SSD NVMe', 'NVIDIA RTX 4060 8GB', '15.6" FHD 165Hz',
  '{gaming,streaming}', NULL, 2, true, 'push'),

 ('MacBook Air M2', 'Laptop ultradelgada, gran autonomía, ideal para diseño y movilidad.',
  1, 'Apple', 27999.00, 7, 3, 'Apple M2', 8, '256GB SSD', 'GPU integrada 8-core', '13.6" Liquid Retina',
  '{diseno,oficina,estudiante}', NULL, 3, true, 'pull'),

 ('Laptop ASUS VivoBook 15', 'Laptop versátil de entrada, ideal para estudiantes y trámites básicos.',
  1, 'ASUS', 9999.00, 25, 8, 'Intel Core i3-1215U', 8, '256GB SSD NVMe', 'Intel UHD (integrada)', '15.6" FHD',
  '{estudiante,oficina}', NULL, 2, true, 'push'),

 ('Laptop Dell XPS 15', 'Laptop premium para creadores de contenido y edición profesional.',
  1, 'Dell', 39999.00, 5, 3, 'Intel Core i7-13700H', 32, '1TB SSD NVMe', 'NVIDIA RTX 4050 6GB', '15.6" OLED 3.5K',
  '{diseno,programacion,gaming}', NULL, 1, true, 'pull'),

 ('PC Escritorio Oficina Pro', 'Equipo de escritorio compacto para trabajo de oficina y trámites.',
  2, 'HP', 8999.00, 14, 5, 'Intel Core i3-12100', 8, '256GB SSD', 'Intel UHD 730 (integrada)', 'N/A (sin monitor)',
  '{oficina,estudiante}', NULL, 2, true, 'push'),

 ('PC Gamer RTX 4070', 'Torre gamer de alto desempeño para juegos en 1440p y creación de contenido.',
  2, 'ArmadoTech', 34999.00, 6, 3, 'AMD Ryzen 7 7700X', 32, '2TB SSD NVMe', 'NVIDIA RTX 4070 12GB', 'N/A (sin monitor)',
  '{gaming,streaming,diseno}', NULL, 3, true, 'pull'),

 ('PC Workstation Diseño', 'Estación de trabajo para renderizado 3D, edición de video y CAD.',
  2, 'ArmadoTech', 54999.00, 3, 2, 'Intel Core i9-13900', 64, '2TB SSD NVMe + 4TB HDD', 'NVIDIA RTX 4080 16GB', 'N/A (sin monitor)',
  '{diseno,servidor,programacion}', NULL, 1, true, 'pull'),

 ('PC Servidor Mini Torre', 'Equipo confiable para servidor doméstico o de pequeña oficina, bajo consumo.',
  2, 'HP', 12999.00, 8, 4, 'Intel Xeon E-2314', 16, '1TB SSD + 4TB HDD', 'Intel UHD P750', 'N/A (sin monitor)',
  '{servidor,oficina}', NULL, 2, true, 'push'),

 ('Tarjeta Gráfica RTX 4060 Ti', 'GPU dedicada de gama media-alta para gaming en 1440p y trabajo creativo.',
  3, 'ASUS', 8499.00, 20, 6, NULL, NULL, NULL, 'NVIDIA RTX 4060 Ti 8GB', NULL,
  '{gaming,diseno,streaming}', NULL, 2, true, 'push'),

 ('Procesador AMD Ryzen 5 7600', 'CPU de 6 núcleos, gran relación precio-rendimiento para gaming y multitarea.',
  3, 'AMD', 4299.00, 30, 8, 'AMD Ryzen 5 7600 (6C/12T)', NULL, NULL, NULL, NULL,
  '{gaming,oficina,programacion}', NULL, 1, true, 'push'),

 ('Memoria RAM Kingston Fury 32GB (2x16)', 'Kit de memoria DDR5 de alto rendimiento para gaming y multitarea pesada.',
  3, 'Kingston', 2199.00, 40, 10, NULL, 32, NULL, NULL, NULL,
  '{gaming,diseno,programacion}', NULL, 3, true, 'push'),

 ('SSD NVMe Samsung 980 1TB', 'Unidad de estado sólido ultrarrápida para sistema operativo y juegos.',
  3, 'Samsung', 1699.00, 45, 10, NULL, NULL, '1TB SSD NVMe', NULL, NULL,
  '{gaming,oficina,estudiante,programacion,diseno}', NULL, 2, true, 'push'),

 ('Fuente de Poder 650W 80+ Bronze', 'Fuente confiable y eficiente para equipos gamer de gama media.',
  3, 'EVGA', 1499.00, 22, 6, NULL, NULL, NULL, NULL, NULL,
  '{gaming,oficina}', NULL, 1, true, 'push'),

 ('Monitor Gamer 27" 165Hz', 'Monitor curvo QHD con alta tasa de refresco para gaming competitivo.',
  5, 'Samsung', 5999.00, 16, 5, NULL, NULL, NULL, NULL, '27" QHD 165Hz Curvo',
  '{gaming,streaming,diseno}', NULL, 3, true, 'push'),

 ('Monitor Oficina 24" IPS', 'Monitor Full HD con panel IPS, ideal para productividad y estudio.',
  5, 'LG', 2799.00, 28, 8, NULL, NULL, NULL, NULL, '24" FHD IPS',
  '{oficina,estudiante,programacion}', NULL, 2, true, 'push'),

 ('Teclado Mecánico RGB', 'Teclado mecánico switches rojos con retroiluminación RGB personalizable.',
  4, 'Logitech', 1299.00, 35, 10, NULL, NULL, NULL, NULL, NULL,
  '{gaming,streaming}', NULL, 3, true, 'push'),

 ('Mouse Inalámbrico Ergonómico', 'Mouse silencioso e inalámbrico, ideal para largas jornadas de oficina.',
  4, 'Logitech', 599.00, 50, 15, NULL, NULL, NULL, NULL, NULL,
  '{oficina,estudiante,programacion}', NULL, 2, true, 'push'),

 ('Audífonos Gamer 7.1 Surround', 'Audífonos con sonido envolvente y micrófono retráctil para gaming.',
  6, 'HyperX', 1399.00, 24, 8, NULL, NULL, NULL, NULL, NULL,
  '{gaming,streaming}', NULL, 1, true, 'push'),

 ('Webcam Full HD 1080p', 'Webcam con enfoque automático, ideal para streaming y videollamadas.',
  6, 'Logitech', 999.00, 3, 5, NULL, NULL, NULL, NULL, NULL,
  '{streaming,oficina}', NULL, 3, true, 'pull');

-- ---------------------------------------------------------
-- ARMADOR DE PC: metadatos de compatibilidad sobre los
-- componentes ya sembrados, y piezas nuevas (placas base,
-- gabinetes, y una segunda opción de CPU/RAM/GPU/fuente) para
-- tener opciones reales en los dos zócalos (AM4/AM5) y formatos
-- (ATX/MicroATX) que el armador necesita validar.
-- ---------------------------------------------------------
UPDATE productos SET tipo_componente = 'gpu', consumo_w = 160 WHERE nombre = 'Tarjeta Gráfica RTX 4060 Ti';
UPDATE productos SET tipo_componente = 'cpu', socket = 'AM5', consumo_w = 65 WHERE nombre = 'Procesador AMD Ryzen 5 7600';
UPDATE productos SET tipo_componente = 'ram', ram_tipo = 'DDR5' WHERE nombre = 'Memoria RAM Kingston Fury 32GB (2x16)';
UPDATE productos SET tipo_componente = 'almacenamiento' WHERE nombre = 'SSD NVMe Samsung 980 1TB';
UPDATE productos SET tipo_componente = 'fuente', potencia_w = 650 WHERE nombre = 'Fuente de Poder 650W 80+ Bronze';

INSERT INTO productos
 (nombre, descripcion, categoria_id, marca, precio, stock, stock_minimo,
  uso_recomendado, imagen_url, proveedor_id, activo, restock,
  tipo_componente, socket, ram_tipo, formato, consumo_w, potencia_w)
VALUES
 ('Placa Base ASUS TUF Gaming B650-Plus', 'Placa base ATX socket AM5 con soporte DDR5, ideal para procesadores Ryzen de última generación.',
  3, 'ASUS', 3499.00, 12, 4, '{gaming,diseno,programacion}', NULL, 2, true, 'push',
  'placa_base', 'AM5', 'DDR5', 'ATX', NULL, NULL),

 ('Placa Base Gigabyte B450M DS3H', 'Placa base MicroATX socket AM4 con soporte DDR4, opción confiable de entrada para armar equipos AMD.',
  3, 'Gigabyte', 1799.00, 15, 5, '{oficina,estudiante,programacion}', NULL, 1, true, 'push',
  'placa_base', 'AM4', 'DDR4', 'MicroATX', NULL, NULL),

 ('Procesador AMD Ryzen 5 5600', 'CPU de 6 núcleos socket AM4, excelente relación precio-rendimiento para equipos de entrada y gama media.',
  3, 'AMD', 2799.00, 20, 6, '{oficina,estudiante,gaming}', NULL, 1, true, 'push',
  'cpu', 'AM4', NULL, NULL, 65, NULL),

 ('Memoria RAM Corsair Vengeance 16GB (2x8) DDR4', 'Kit de memoria DDR4 confiable para equipos de oficina, estudio y programación.',
  3, 'Corsair', 949.00, 30, 8, '{oficina,estudiante,programacion}', NULL, 3, true, 'push',
  'ram', NULL, 'DDR4', NULL, NULL, NULL),

 ('Tarjeta Gráfica RTX 4060', 'GPU dedicada de entrada a gama media, ideal para gaming en 1080p y edición ligera.',
  3, 'MSI', 6499.00, 14, 5, '{gaming,diseno}', NULL, 2, true, 'push',
  'gpu', NULL, NULL, NULL, 115, NULL),

 ('Fuente de Poder 750W 80+ Gold', 'Fuente de alta eficiencia para equipos gamer y estaciones de trabajo con tarjeta gráfica de gama alta.',
  3, 'Corsair', 2199.00, 10, 4, '{gaming,diseno}', NULL, 3, true, 'push',
  'fuente', NULL, NULL, NULL, NULL, 750),

 ('Gabinete NZXT H510', 'Gabinete ATX con buen flujo de aire y panel lateral de vidrio templado.',
  3, 'NZXT', 1699.00, 12, 4, '{gaming,diseno}', NULL, 2, true, 'push',
  'gabinete', NULL, NULL, 'ATX', NULL, NULL),

 ('Gabinete Cooler Master Q300L', 'Gabinete MicroATX compacto, ideal para equipos de oficina o gaming de espacio reducido.',
  3, 'Cooler Master', 1199.00, 16, 5, '{oficina,estudiante}', NULL, 1, true, 'push',
  'gabinete', NULL, NULL, 'MicroATX', NULL, NULL);

-- Costo de compra al proveedor: ~70% del precio de venta.

-- ---------------------------------------------------------
-- MÁS PRODUCTOS (variedad de marcas). Van después de los 28
-- originales para no mover los ids que usan los pedidos, favoritos
-- y reseñas de ejemplo.
-- ---------------------------------------------------------
INSERT INTO productos
 (nombre, descripcion, categoria_id, marca, precio, stock, stock_minimo,
  procesador, ram_gb, almacenamiento, tarjeta_grafica, pantalla,
  uso_recomendado, imagen_url, proveedor_id, activo, restock)
VALUES
 ('Laptop HP Pavilion 15', 'Laptop de uso diario con buen teclado y pantalla amplia para estudio y oficina.',
  1, 'HP', 12999.00, 16, 5, 'AMD Ryzen 5 7530U', 16, '512GB SSD NVMe', 'AMD Radeon (integrada)', '15.6" FHD IPS',
  '{oficina,estudiante,programacion}', NULL, 1, true, 'push'),

 ('Laptop Acer Nitro V 15', 'Laptop gamer de entrada con RTX 4050 y pantalla de 144Hz.',
  1, 'Acer', 19999.00, 11, 4, 'Intel Core i5-13420H', 16, '512GB SSD NVMe', 'NVIDIA RTX 4050 6GB', '15.6" FHD 144Hz',
  '{gaming,estudiante}', NULL, 2, true, 'push'),

 ('Laptop MSI Katana 15', 'Laptop gamer con RTX 4060 y procesador Intel de 13a generación.',
  1, 'MSI', 24999.00, 8, 3, 'Intel Core i7-13620H', 16, '1TB SSD NVMe', 'NVIDIA RTX 4060 8GB', '15.6" FHD 144Hz',
  '{gaming,streaming}', NULL, 2, true, 'push'),

 ('Laptop ASUS ROG Strix G16', 'Laptop gamer de alto rendimiento con RTX 4070 y pantalla QHD+ de 240Hz.',
  1, 'ASUS', 42999.00, 5, 2, 'Intel Core i9-14900HX', 32, '1TB SSD NVMe', 'NVIDIA RTX 4070 8GB', '16" QHD+ 240Hz',
  '{gaming,streaming,diseno}', NULL, 2, true, 'pull'),

 ('Laptop Huawei MateBook D15', 'Laptop ligera de aluminio con buena autonomía para oficina y escuela.',
  1, 'Huawei', 11499.00, 13, 4, 'Intel Core i5-1155G7', 8, '512GB SSD NVMe', 'Intel Iris Xe (integrada)', '15.6" FHD IPS',
  '{oficina,estudiante}', NULL, 3, true, 'push'),

 ('MacBook Pro 14 M3 Pro', 'Laptop profesional para edición de video, diseño y desarrollo, con pantalla Liquid Retina XDR.',
  1, 'Apple', 46999.00, 4, 2, 'Apple M3 Pro', 18, '512GB SSD', 'GPU integrada 14-core', '14.2" Liquid Retina XDR',
  '{diseno,programacion,streaming}', NULL, 3, true, 'pull'),

 ('PC HP Pavilion Desktop TP01', 'Equipo de escritorio compacto para oficina, tareas escolares y multimedia.',
  2, 'HP', 13499.00, 9, 3, 'Intel Core i5-12400', 16, '512GB SSD NVMe', 'Intel UHD 730 (integrada)', NULL,
  '{oficina,estudiante}', NULL, 1, true, 'push'),

 ('PC Gamer Acer Nitro 50', 'PC gamer lista para jugar en 1080p con RTX 4060 y procesador Intel de 13a generación.',
  2, 'Acer', 26999.00, 6, 3, 'Intel Core i5-13400F', 16, '1TB SSD NVMe', 'NVIDIA RTX 4060 8GB', NULL,
  '{gaming,streaming}', NULL, 2, true, 'pull'),

 ('PC Dell OptiPlex 7010 Micro', 'Mini PC empresarial que cabe detrás del monitor, ideal para puestos de oficina.',
  2, 'Dell', 15999.00, 10, 4, 'Intel Core i5-13500T', 16, '256GB SSD NVMe', 'Intel UHD 770 (integrada)', NULL,
  '{oficina}', NULL, 1, true, 'push'),

 ('Monitor LG UltraGear 27" 144Hz', 'Monitor gamer IPS QHD con 144Hz y 1ms para juegos competitivos.',
  5, 'LG', 6299.00, 12, 4, NULL, NULL, NULL, NULL, '27" QHD IPS 144Hz',
  '{gaming,streaming}', NULL, 2, true, 'push'),

 ('Monitor Samsung Odyssey G5 32" Curvo', 'Monitor curvo QHD de 32 pulgadas para una experiencia más inmersiva.',
  5, 'Samsung', 7499.00, 7, 3, NULL, NULL, NULL, NULL, '32" QHD VA 165Hz curvo',
  '{gaming}', NULL, 2, true, 'push'),

 ('Monitor AOC 24G2 24" 144Hz', 'Monitor gamer de entrada con panel IPS y 144Hz a un gran precio.',
  5, 'AOC', 3499.00, 18, 5, NULL, NULL, NULL, NULL, '24" FHD IPS 144Hz',
  '{gaming,estudiante}', NULL, 1, true, 'push'),

 ('Monitor Dell UltraSharp U2723QE 27" 4K', 'Monitor profesional 4K con USB-C y alta precisión de color.',
  5, 'Dell', 12499.00, 5, 2, NULL, NULL, NULL, NULL, '27" 4K IPS USB-C',
  '{diseno,programacion,oficina}', NULL, 1, true, 'pull'),

 ('Monitor ASUS ProArt PA278QV 27"', 'Monitor para diseño con calibración de fábrica y cobertura 100% sRGB.',
  5, 'ASUS', 6999.00, 6, 3, NULL, NULL, NULL, NULL, '27" QHD IPS 100% sRGB',
  '{diseno}', NULL, 2, true, 'pull'),

 ('Monitor BenQ GW2490 24"', 'Monitor de oficina con tecnología de cuidado visual y marcos delgados.',
  5, 'BenQ', 2499.00, 20, 6, NULL, NULL, NULL, NULL, '24" FHD IPS',
  '{oficina,estudiante}', NULL, 3, true, 'push'),

 ('Mouse Logitech G502 Hero', 'Mouse gamer con sensor HERO de 25K DPI, 11 botones y pesas ajustables.',
  4, 'Logitech', 899.00, 30, 8, NULL, NULL, NULL, NULL, NULL,
  '{gaming}', NULL, 1, true, 'push'),

 ('Mouse Razer DeathAdder V3', 'Mouse gamer ergonómico y ligero de 59 g para esports.',
  4, 'Razer', 1499.00, 15, 5, NULL, NULL, NULL, NULL, NULL,
  '{gaming,streaming}', NULL, 2, true, 'push'),

 ('Mouse Logitech MX Master 3S', 'Mouse inalámbrico de productividad con scroll electromagnético y clics silenciosos.',
  4, 'Logitech', 1899.00, 14, 5, NULL, NULL, NULL, NULL, NULL,
  '{oficina,diseno,programacion}', NULL, 1, true, 'push'),

 ('Teclado Razer BlackWidow V4', 'Teclado mecánico gamer con switches Razer Green y RGB Chroma.',
  4, 'Razer', 2799.00, 9, 4, NULL, NULL, NULL, NULL, NULL,
  '{gaming,streaming}', NULL, 2, true, 'pull'),

 ('Teclado HyperX Alloy Origins', 'Teclado mecánico compacto de aluminio con switches HyperX Red.',
  4, 'HyperX', 1699.00, 12, 4, NULL, NULL, NULL, NULL, NULL,
  '{gaming,programacion}', NULL, 3, true, 'push'),

 ('Teclado Logitech MX Keys', 'Teclado inalámbrico de perfil bajo para escribir cómodo todo el día.',
  4, 'Logitech', 2199.00, 11, 4, NULL, NULL, NULL, NULL, NULL,
  '{oficina,programacion,diseno}', NULL, 1, true, 'push'),

 ('Audífonos Razer BlackShark V2 X', 'Audífonos gamer ligeros con sonido envolvente 7.1 y micrófono cardioide.',
  6, 'Razer', 999.00, 20, 6, NULL, NULL, NULL, NULL, NULL,
  '{gaming,streaming}', NULL, 2, true, 'push'),

 ('Audífonos SteelSeries Arctis Nova 7', 'Audífonos inalámbricos multiplataforma con 38 horas de batería.',
  6, 'SteelSeries', 3499.00, 7, 3, NULL, NULL, NULL, NULL, NULL,
  '{gaming,streaming}', NULL, 3, true, 'pull'),

 ('Webcam Logitech C920 HD Pro', 'Webcam Full HD 1080p con dos micrófonos para videollamadas y clases.',
  6, 'Logitech', 1399.00, 16, 5, NULL, NULL, NULL, NULL, NULL,
  '{oficina,estudiante,streaming}', NULL, 1, true, 'push'),

 ('Hub USB-C Anker 7 en 1', 'Adaptador USB-C con HDMI 4K, lector SD y carga de 100W para laptops.',
  6, 'Anker', 799.00, 25, 8, NULL, NULL, NULL, NULL, NULL,
  '{oficina,diseno,programacion}', NULL, 3, true, 'push');

INSERT INTO productos
 (nombre, descripcion, categoria_id, marca, precio, stock, stock_minimo,
  uso_recomendado, imagen_url, proveedor_id, activo, restock,
  tipo_componente, socket, ram_tipo, formato, consumo_w, potencia_w)
VALUES
 ('Procesador Intel Core i5-13400F', 'CPU de 10 núcleos socket LGA1700, gran opción para gaming en 1080p sin gráficos integrados.',
  3, 'Intel', 3699.00, 16, 5, '{gaming,programacion}', NULL, 1, true, 'push',
  'cpu', 'LGA1700', NULL, NULL, 65, NULL),

 ('Procesador Intel Core i7-14700K', 'CPU de 20 núcleos socket LGA1700 para gaming exigente, streaming y edición de video.',
  3, 'Intel', 8499.00, 7, 3, '{gaming,streaming,diseno}', NULL, 2, true, 'pull',
  'cpu', 'LGA1700', NULL, NULL, 125, NULL),

 ('Procesador AMD Ryzen 7 7800X3D', 'CPU socket AM5 con 3D V-Cache, de lo mejor para gaming.',
  3, 'AMD', 8999.00, 6, 3, '{gaming,streaming}', NULL, 2, true, 'pull',
  'cpu', 'AM5', NULL, NULL, 120, NULL),

 ('Placa Base MSI PRO B760M-A', 'Placa base MicroATX socket LGA1700 con soporte DDR5 para procesadores Intel de 12a a 14a generación.',
  3, 'MSI', 2999.00, 10, 4, '{oficina,programacion,gaming}', NULL, 1, true, 'push',
  'placa_base', 'LGA1700', 'DDR5', 'MicroATX', NULL, NULL),

 ('Placa Base ASRock B760 Pro RS', 'Placa base ATX socket LGA1700 con DDR4, buena opción para reutilizar memoria.',
  3, 'ASRock', 2599.00, 8, 3, '{oficina,estudiante,gaming}', NULL, 3, true, 'push',
  'placa_base', 'LGA1700', 'DDR4', 'ATX', NULL, NULL),

 ('Placa Base MSI MAG B650 Tomahawk', 'Placa base ATX socket AM5 DDR5 con buena alimentación para Ryzen 7 y 9.',
  3, 'MSI', 4799.00, 6, 3, '{gaming,streaming,diseno}', NULL, 2, true, 'pull',
  'placa_base', 'AM5', 'DDR5', 'ATX', NULL, NULL),

 ('Memoria RAM Crucial 16GB DDR5 5600', 'Módulo DDR5 de 16 GB a 5600 MHz para plataformas AM5 e Intel recientes.',
  3, 'Crucial', 1099.00, 22, 6, '{oficina,programacion,estudiante}', NULL, 3, true, 'push',
  'ram', NULL, 'DDR5', NULL, NULL, NULL),

 ('Memoria RAM G.Skill Ripjaws V 32GB (2x16) DDR4', 'Kit DDR4 de 32 GB a 3600 MHz para gaming y edición en plataformas DDR4.',
  3, 'G.Skill', 1599.00, 14, 5, '{gaming,diseno,programacion}', NULL, 2, true, 'push',
  'ram', NULL, 'DDR4', NULL, NULL, NULL),

 ('Tarjeta Gráfica AMD Radeon RX 7600', 'GPU de 8 GB para gaming en 1080p con gran relación precio-rendimiento.',
  3, 'Sapphire', 5999.00, 9, 4, '{gaming}', NULL, 2, true, 'push',
  'gpu', NULL, NULL, NULL, 165, NULL),

 ('Tarjeta Gráfica RTX 4070 Super', 'GPU de 12 GB para gaming en 1440p, streaming y render.',
  3, 'ASUS', 13999.00, 5, 2, '{gaming,streaming,diseno}', NULL, 2, true, 'pull',
  'gpu', NULL, NULL, NULL, 220, NULL),

 ('Tarjeta Gráfica AMD Radeon RX 7700 XT', 'GPU de 12 GB para gaming fluido en 1440p.',
  3, 'XFX', 9999.00, 6, 3, '{gaming,streaming}', NULL, 3, true, 'pull',
  'gpu', NULL, NULL, NULL, 245, NULL),

 ('SSD NVMe WD Black SN770 1TB', 'Unidad NVMe PCIe 4.0 de hasta 5150 MB/s, ideal para juegos.',
  3, 'Western Digital', 1499.00, 20, 6, '{gaming,diseno,programacion}', NULL, 1, true, 'push',
  'almacenamiento', NULL, NULL, NULL, NULL, NULL),

 ('SSD NVMe Crucial P3 Plus 2TB', 'Unidad NVMe de 2 TB para bibliotecas grandes de juegos y proyectos.',
  3, 'Crucial', 2499.00, 12, 4, '{gaming,diseno,streaming}', NULL, 3, true, 'push',
  'almacenamiento', NULL, NULL, NULL, NULL, NULL),

 ('SSD NVMe Kingston NV2 500GB', 'Unidad NVMe económica para equipos de oficina y estudio.',
  3, 'Kingston', 649.00, 28, 8, '{oficina,estudiante}', NULL, 1, true, 'push',
  'almacenamiento', NULL, NULL, NULL, NULL, NULL),

 ('Fuente de Poder Corsair RM850e 850W 80+ Gold', 'Fuente modular 850 W Gold, silenciosa, para equipos con GPU de gama alta.',
  3, 'Corsair', 2899.00, 9, 3, '{gaming,streaming,diseno}', NULL, 3, true, 'push',
  'fuente', NULL, NULL, NULL, NULL, 850),

 ('Fuente de Poder Seasonic Focus GX-1000 1000W', 'Fuente modular 1000 W 80+ Gold para configuraciones muy exigentes.',
  3, 'Seasonic', 4299.00, 4, 2, '{gaming,streaming}', NULL, 2, true, 'pull',
  'fuente', NULL, NULL, NULL, NULL, 1000),

 ('Fuente de Poder Thermaltake Smart 550W 80+', 'Fuente de 550 W para equipos de oficina y gaming ligero.',
  3, 'Thermaltake', 999.00, 18, 6, '{oficina,estudiante}', NULL, 1, true, 'push',
  'fuente', NULL, NULL, NULL, NULL, 550),

 ('Gabinete Corsair 4000D Airflow', 'Gabinete ATX con frente de malla para muy buen flujo de aire.',
  3, 'Corsair', 1999.00, 10, 4, '{gaming,streaming,diseno}', NULL, 3, true, 'push',
  'gabinete', NULL, NULL, 'ATX', NULL, NULL),

 ('Gabinete Lian Li Lancool 216', 'Gabinete ATX con dos ventiladores frontales de 160 mm incluidos.',
  3, 'Lian Li', 2299.00, 7, 3, '{gaming,streaming}', NULL, 2, true, 'pull',
  'gabinete', NULL, NULL, 'ATX', NULL, NULL),

 ('Gabinete Thermaltake Versa H18', 'Gabinete MicroATX compacto con ventana lateral para equipos de entrada.',
  3, 'Thermaltake', 899.00, 15, 5, '{oficina,estudiante}', NULL, 1, true, 'push',
  'gabinete', NULL, NULL, 'MicroATX', NULL, NULL);

-- Material / construcción de cada producto (la misma lista que
-- public/js/materiales.js; se corrige en el panel: Productos → Editar).
UPDATE productos SET materiales = '{aluminio,plastico}' WHERE nombre = 'Laptop ThinkPad E14';
UPDATE productos SET materiales = '{aluminio,plastico}' WHERE nombre = 'Laptop Gamer Legion 5';
UPDATE productos SET materiales = '{aluminio}' WHERE nombre = 'MacBook Air M2';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Laptop ASUS VivoBook 15';
UPDATE productos SET materiales = '{aluminio,fibra_carbono}' WHERE nombre = 'Laptop Dell XPS 15';
UPDATE productos SET materiales = '{aluminio,plastico}' WHERE nombre = 'Laptop HP Pavilion 15';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Laptop Acer Nitro V 15';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Laptop MSI Katana 15';
UPDATE productos SET materiales = '{aluminio,plastico}' WHERE nombre = 'Laptop ASUS ROG Strix G16';
UPDATE productos SET materiales = '{aluminio}' WHERE nombre = 'Laptop Huawei MateBook D15';
UPDATE productos SET materiales = '{aluminio}' WHERE nombre = 'MacBook Pro 14 M3 Pro';
UPDATE productos SET materiales = '{acero,plastico}' WHERE nombre = 'PC Escritorio Oficina Pro';
UPDATE productos SET materiales = '{acero,vidrio}' WHERE nombre = 'PC Gamer RTX 4070';
UPDATE productos SET materiales = '{acero,aluminio}' WHERE nombre = 'PC Workstation Diseño';
UPDATE productos SET materiales = '{acero,plastico}' WHERE nombre = 'PC Servidor Mini Torre';
UPDATE productos SET materiales = '{acero,plastico}' WHERE nombre = 'PC HP Pavilion Desktop TP01';
UPDATE productos SET materiales = '{acero,plastico}' WHERE nombre = 'PC Gamer Acer Nitro 50';
UPDATE productos SET materiales = '{acero,plastico}' WHERE nombre = 'PC Dell OptiPlex 7010 Micro';
UPDATE productos SET materiales = '{aluminio,plastico,pcb}' WHERE nombre = 'Tarjeta Gráfica RTX 4060 Ti';
UPDATE productos SET materiales = '{aluminio,plastico,pcb}' WHERE nombre = 'Tarjeta Gráfica RTX 4060';
UPDATE productos SET materiales = '{aluminio,plastico,pcb}' WHERE nombre = 'Tarjeta Gráfica RTX 4070 Super';
UPDATE productos SET materiales = '{aluminio,plastico,pcb}' WHERE nombre = 'Tarjeta Gráfica AMD Radeon RX 7600';
UPDATE productos SET materiales = '{aluminio,plastico,pcb}' WHERE nombre = 'Tarjeta Gráfica AMD Radeon RX 7700 XT';
UPDATE productos SET materiales = '{cobre,pcb}' WHERE nombre = 'Procesador AMD Ryzen 5 7600';
UPDATE productos SET materiales = '{cobre,pcb}' WHERE nombre = 'Procesador AMD Ryzen 5 5600';
UPDATE productos SET materiales = '{cobre,pcb}' WHERE nombre = 'Procesador AMD Ryzen 7 7800X3D';
UPDATE productos SET materiales = '{cobre,pcb}' WHERE nombre = 'Procesador Intel Core i5-13400F';
UPDATE productos SET materiales = '{cobre,pcb}' WHERE nombre = 'Procesador Intel Core i7-14700K';
UPDATE productos SET materiales = '{aluminio,pcb}' WHERE nombre = 'Memoria RAM Kingston Fury 32GB (2x16)';
UPDATE productos SET materiales = '{aluminio,pcb}' WHERE nombre = 'Memoria RAM Corsair Vengeance 16GB (2x8) DDR4';
UPDATE productos SET materiales = '{pcb}' WHERE nombre = 'Memoria RAM Crucial 16GB DDR5 5600';
UPDATE productos SET materiales = '{aluminio,pcb}' WHERE nombre = 'Memoria RAM G.Skill Ripjaws V 32GB (2x16) DDR4';
UPDATE productos SET materiales = '{pcb}' WHERE nombre = 'SSD NVMe Samsung 980 1TB';
UPDATE productos SET materiales = '{pcb}' WHERE nombre = 'SSD NVMe WD Black SN770 1TB';
UPDATE productos SET materiales = '{pcb}' WHERE nombre = 'SSD NVMe Crucial P3 Plus 2TB';
UPDATE productos SET materiales = '{pcb}' WHERE nombre = 'SSD NVMe Kingston NV2 500GB';
UPDATE productos SET materiales = '{acero}' WHERE nombre = 'Fuente de Poder 650W 80+ Bronze';
UPDATE productos SET materiales = '{acero}' WHERE nombre = 'Fuente de Poder 750W 80+ Gold';
UPDATE productos SET materiales = '{acero}' WHERE nombre = 'Fuente de Poder Corsair RM850e 850W 80+ Gold';
UPDATE productos SET materiales = '{acero}' WHERE nombre = 'Fuente de Poder Seasonic Focus GX-1000 1000W';
UPDATE productos SET materiales = '{acero}' WHERE nombre = 'Fuente de Poder Thermaltake Smart 550W 80+';
UPDATE productos SET materiales = '{aluminio,pcb}' WHERE nombre = 'Placa Base ASUS TUF Gaming B650-Plus';
UPDATE productos SET materiales = '{pcb}' WHERE nombre = 'Placa Base Gigabyte B450M DS3H';
UPDATE productos SET materiales = '{aluminio,pcb}' WHERE nombre = 'Placa Base MSI PRO B760M-A';
UPDATE productos SET materiales = '{aluminio,pcb}' WHERE nombre = 'Placa Base ASRock B760 Pro RS';
UPDATE productos SET materiales = '{aluminio,pcb}' WHERE nombre = 'Placa Base MSI MAG B650 Tomahawk';
UPDATE productos SET materiales = '{acero,vidrio}' WHERE nombre = 'Gabinete NZXT H510';
UPDATE productos SET materiales = '{acero,plastico,acrilico}' WHERE nombre = 'Gabinete Cooler Master Q300L';
UPDATE productos SET materiales = '{acero,vidrio,plastico}' WHERE nombre = 'Gabinete Corsair 4000D Airflow';
UPDATE productos SET materiales = '{acero,vidrio}' WHERE nombre = 'Gabinete Lian Li Lancool 216';
UPDATE productos SET materiales = '{acero,vidrio}' WHERE nombre = 'Gabinete Thermaltake Versa H18';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Monitor Gamer 27" 165Hz';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Monitor Oficina 24" IPS';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Monitor LG UltraGear 27" 144Hz';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Monitor Samsung Odyssey G5 32" Curvo';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Monitor AOC 24G2 24" 144Hz';
UPDATE productos SET materiales = '{aluminio,plastico}' WHERE nombre = 'Monitor Dell UltraSharp U2723QE 27" 4K';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Monitor ASUS ProArt PA278QV 27"';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Monitor BenQ GW2490 24"';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Teclado Mecánico RGB';
UPDATE productos SET materiales = '{aluminio,plastico}' WHERE nombre = 'Teclado Razer BlackWidow V4';
UPDATE productos SET materiales = '{aluminio,plastico}' WHERE nombre = 'Teclado HyperX Alloy Origins';
UPDATE productos SET materiales = '{aluminio,plastico}' WHERE nombre = 'Teclado Logitech MX Keys';
UPDATE productos SET materiales = '{plastico,caucho}' WHERE nombre = 'Mouse Inalámbrico Ergonómico';
UPDATE productos SET materiales = '{plastico,caucho}' WHERE nombre = 'Mouse Logitech G502 Hero';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Mouse Razer DeathAdder V3';
UPDATE productos SET materiales = '{plastico,caucho}' WHERE nombre = 'Mouse Logitech MX Master 3S';
UPDATE productos SET materiales = '{plastico,piel_sintetica}' WHERE nombre = 'Audífonos Gamer 7.1 Surround';
UPDATE productos SET materiales = '{plastico,piel_sintetica}' WHERE nombre = 'Audífonos Razer BlackShark V2 X';
UPDATE productos SET materiales = '{plastico,acero,tela}' WHERE nombre = 'Audífonos SteelSeries Arctis Nova 7';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Webcam Full HD 1080p';
UPDATE productos SET materiales = '{plastico}' WHERE nombre = 'Webcam Logitech C920 HD Pro';
UPDATE productos SET materiales = '{aluminio}' WHERE nombre = 'Hub USB-C Anker 7 en 1';

UPDATE productos SET costo_unitario = ROUND(precio * 0.7, 2);

INSERT INTO config_scm (clave, valor) VALUES ('reabasto_automatico', 'si'), ('entrega', 'fecha');

-- ---------------------------------------------------------
-- SIN DATOS DE EJEMPLO: no se crean clientes, pedidos, puntos,
-- monederos, reseñas, tickets ni interacciones de prueba. Todo lo
-- que aparezca en el CRM, ERP y reportes viene de uso real de la
-- tienda (registros, compras y atención).
-- ---------------------------------------------------------

-- =========================================================
-- ETAPA 4: impuestos, promociones, destacados y monedero
-- =========================================================

-- Impuestos configurables (se aplican todos los activos en el checkout)
INSERT INTO impuestos (nombre, porcentaje, descripcion, estado) VALUES
 ('IVA',                    16.00, 'Impuesto al Valor Agregado, tasa general', 'activo'),
 ('IVA región fronteriza',   8.00, 'Tasa reducida para la región fronteriza norte y sur (no se usa en la tienda en línea)', 'inactivo');

-- Productos destacados de la portada
UPDATE productos SET destacado = true WHERE id IN (2, 30, 7, 63, 56, 15, 41, 47, 51);

-- Promociones de lanzamiento (vigencia desde la fecha de instalación)
INSERT INTO promociones (nombre, descripcion, tipo_descuento, valor, alcance, categoria_id, producto_id, fecha_inicio, fecha_fin, estado, mostrar_banner, usuario_id) VALUES
 ('Semana de laptops', '10% de descuento en todas las laptops.', 'porcentaje', 10, 'categoria',
   (SELECT id FROM categorias WHERE nombre = 'Laptops'), NULL,
   CURRENT_DATE - INTERVAL '3 days', CURRENT_DATE + INTERVAL '30 days', 'activa', true, 1),
 ('Periféricos gamer', '15% de descuento en periféricos.', 'porcentaje', 15, 'categoria',
   (SELECT id FROM categorias WHERE nombre = 'Periféricos'), NULL,
   CURRENT_DATE - INTERVAL '1 days', CURRENT_DATE + INTERVAL '20 days', 'activa', true, 1),
 ('$500 menos en tu monitor', '$500 de descuento por pieza en el monitor seleccionado.', 'monto', 500, 'producto',
   NULL, 15, CURRENT_DATE - INTERVAL '2 days', CURRENT_DATE + INTERVAL '15 days', 'activa', true, 1);

-- =========================================================
--  Listo. Cuenta inicial del panel:
--    admin@kozmok.mx  /  Admin#KZ2026
--  Al entrar la primera vez pide cambiar la contraseña. Los demás
--  empleados se dan de alta desde el panel (Cuentas y equipo).
-- =========================================================

-- Las promociones iniciales cuentan como "ya avisadas": al configurar Gmail
-- no se manda el boletín de algo que ya existía antes de abrir la tienda.
UPDATE promociones SET boletin_enviado = CURRENT_TIMESTAMP;
