// =========================================================
// Materiales de construcción de los productos (de qué está hecho:
// chasis, carcasa, paneles). Lo usan el servidor (require: valida lo que
// se guarda y llena los productos de ejemplo) y las páginas (<script>:
// ficha y filtro de la tienda, comparador y panel de Productos).
// =========================================================
(function (raiz) {
    const LISTA = [
        { id: 'aluminio', nombre: 'Aluminio' },
        { id: 'magnesio', nombre: 'Aleación de magnesio' },
        { id: 'acero', nombre: 'Acero' },
        { id: 'fibra_carbono', nombre: 'Fibra de carbono' },
        { id: 'plastico', nombre: 'Plástico ABS' },
        { id: 'policarbonato', nombre: 'Policarbonato' },
        { id: 'acrilico', nombre: 'Acrílico' },
        { id: 'vidrio', nombre: 'Vidrio templado' },
        { id: 'cobre', nombre: 'Cobre' },
        { id: 'pcb', nombre: 'Tarjeta PCB (fibra de vidrio)' },
        { id: 'caucho', nombre: 'Caucho / silicón' },
        { id: 'tela', nombre: 'Tela / malla' },
        { id: 'piel_sintetica', nombre: 'Piel sintética' },
    ];
    const POR_ID = Object.fromEntries(LISTA.map((m) => [m.id, m.nombre]));
    const nombre = (id) => POR_ID[id] || id;
    // Deja solo ids válidos, sin repetir y en el orden de la lista.
    function limpiar(valor) {
        const v = Array.isArray(valor) ? valor : String(valor || '').split(',');
        const set = new Set(v.map((x) => String(x).trim()));
        return LISTA.map((m) => m.id).filter((id) => set.has(id));
    }
    const texto = (ids) => (ids || []).map(nombre).join(', ');

    // Material de los productos de ejemplo (por nombre). Es un punto de
    // partida: se revisa y se corrige en el panel (Productos → Editar).
    const INICIALES = {
        'Laptop ThinkPad E14': ['aluminio', 'plastico'],
        'Laptop Gamer Legion 5': ['aluminio', 'plastico'],
        'MacBook Air M2': ['aluminio'],
        'Laptop ASUS VivoBook 15': ['plastico'],
        'Laptop Dell XPS 15': ['aluminio', 'fibra_carbono'],
        'Laptop HP Pavilion 15': ['aluminio', 'plastico'],
        'Laptop Acer Nitro V 15': ['plastico'],
        'Laptop MSI Katana 15': ['plastico'],
        'Laptop ASUS ROG Strix G16': ['aluminio', 'plastico'],
        'Laptop Huawei MateBook D15': ['aluminio'],
        'MacBook Pro 14 M3 Pro': ['aluminio'],
        'PC Escritorio Oficina Pro': ['acero', 'plastico'],
        'PC Gamer RTX 4070': ['acero', 'vidrio'],
        'PC Workstation Diseño': ['acero', 'aluminio'],
        'PC Servidor Mini Torre': ['acero', 'plastico'],
        'PC HP Pavilion Desktop TP01': ['acero', 'plastico'],
        'PC Gamer Acer Nitro 50': ['acero', 'plastico'],
        'PC Dell OptiPlex 7010 Micro': ['acero', 'plastico'],
        'Tarjeta Gráfica RTX 4060 Ti': ['aluminio', 'plastico', 'pcb'],
        'Tarjeta Gráfica RTX 4060': ['aluminio', 'plastico', 'pcb'],
        'Tarjeta Gráfica RTX 4070 Super': ['aluminio', 'plastico', 'pcb'],
        'Tarjeta Gráfica AMD Radeon RX 7600': ['aluminio', 'plastico', 'pcb'],
        'Tarjeta Gráfica AMD Radeon RX 7700 XT': ['aluminio', 'plastico', 'pcb'],
        'Procesador AMD Ryzen 5 7600': ['cobre', 'pcb'],
        'Procesador AMD Ryzen 5 5600': ['cobre', 'pcb'],
        'Procesador AMD Ryzen 7 7800X3D': ['cobre', 'pcb'],
        'Procesador Intel Core i5-13400F': ['cobre', 'pcb'],
        'Procesador Intel Core i7-14700K': ['cobre', 'pcb'],
        'Memoria RAM Kingston Fury 32GB (2x16)': ['aluminio', 'pcb'],
        'Memoria RAM Corsair Vengeance 16GB (2x8) DDR4': ['aluminio', 'pcb'],
        'Memoria RAM Crucial 16GB DDR5 5600': ['pcb'],
        'Memoria RAM G.Skill Ripjaws V 32GB (2x16) DDR4': ['aluminio', 'pcb'],
        'SSD NVMe Samsung 980 1TB': ['pcb'],
        'SSD NVMe WD Black SN770 1TB': ['pcb'],
        'SSD NVMe Crucial P3 Plus 2TB': ['pcb'],
        'SSD NVMe Kingston NV2 500GB': ['pcb'],
        'Fuente de Poder 650W 80+ Bronze': ['acero'],
        'Fuente de Poder 750W 80+ Gold': ['acero'],
        'Fuente de Poder Corsair RM850e 850W 80+ Gold': ['acero'],
        'Fuente de Poder Seasonic Focus GX-1000 1000W': ['acero'],
        'Fuente de Poder Thermaltake Smart 550W 80+': ['acero'],
        'Placa Base ASUS TUF Gaming B650-Plus': ['aluminio', 'pcb'],
        'Placa Base Gigabyte B450M DS3H': ['pcb'],
        'Placa Base MSI PRO B760M-A': ['aluminio', 'pcb'],
        'Placa Base ASRock B760 Pro RS': ['aluminio', 'pcb'],
        'Placa Base MSI MAG B650 Tomahawk': ['aluminio', 'pcb'],
        'Gabinete NZXT H510': ['acero', 'vidrio'],
        'Gabinete Cooler Master Q300L': ['acero', 'plastico', 'acrilico'],
        'Gabinete Corsair 4000D Airflow': ['acero', 'vidrio', 'plastico'],
        'Gabinete Lian Li Lancool 216': ['acero', 'vidrio'],
        'Gabinete Thermaltake Versa H18': ['acero', 'vidrio'],
        'Monitor Gamer 27" 165Hz': ['plastico'],
        'Monitor Oficina 24" IPS': ['plastico'],
        'Monitor LG UltraGear 27" 144Hz': ['plastico'],
        'Monitor Samsung Odyssey G5 32" Curvo': ['plastico'],
        'Monitor AOC 24G2 24" 144Hz': ['plastico'],
        'Monitor Dell UltraSharp U2723QE 27" 4K': ['aluminio', 'plastico'],
        'Monitor ASUS ProArt PA278QV 27"': ['plastico'],
        'Monitor BenQ GW2490 24"': ['plastico'],
        'Teclado Mecánico RGB': ['plastico'],
        'Teclado Razer BlackWidow V4': ['aluminio', 'plastico'],
        'Teclado HyperX Alloy Origins': ['aluminio', 'plastico'],
        'Teclado Logitech MX Keys': ['aluminio', 'plastico'],
        'Mouse Inalámbrico Ergonómico': ['plastico', 'caucho'],
        'Mouse Logitech G502 Hero': ['plastico', 'caucho'],
        'Mouse Razer DeathAdder V3': ['plastico'],
        'Mouse Logitech MX Master 3S': ['plastico', 'caucho'],
        'Audífonos Gamer 7.1 Surround': ['plastico', 'piel_sintetica'],
        'Audífonos Razer BlackShark V2 X': ['plastico', 'piel_sintetica'],
        'Audífonos SteelSeries Arctis Nova 7': ['plastico', 'acero', 'tela'],
        'Webcam Full HD 1080p': ['plastico'],
        'Webcam Logitech C920 HD Pro': ['plastico'],
        'Hub USB-C Anker 7 en 1': ['aluminio'],
    };

    const api = { LISTA, nombre, limpiar, texto, INICIALES };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else raiz.Materiales = api;
})(typeof window !== 'undefined' ? window : this);
