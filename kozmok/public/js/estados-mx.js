// Estados de México con la clave de 2 letras que usan las paqueterías
// (Envia.com). La misma lista que envia.js; está aquí para que el selector
// de "Estado" siempre tenga opciones, aunque el servidor tarde en responder.
window.ESTADOS_MX = [
    ['AG', 'Aguascalientes'], ['BC', 'Baja California'], ['BS', 'Baja California Sur'], ['CM', 'Campeche'],
    ['CS', 'Chiapas'], ['CH', 'Chihuahua'], ['CX', 'Ciudad de México'], ['CO', 'Coahuila'], ['CL', 'Colima'],
    ['DG', 'Durango'], ['GT', 'Guanajuato'], ['GR', 'Guerrero'], ['HG', 'Hidalgo'], ['JA', 'Jalisco'],
    ['MI', 'Michoacán'], ['MO', 'Morelos'], ['EM', 'Estado de México'], ['NA', 'Nayarit'], ['NL', 'Nuevo León'],
    ['OA', 'Oaxaca'], ['PU', 'Puebla'], ['QT', 'Querétaro'], ['QR', 'Quintana Roo'], ['SL', 'San Luis Potosí'],
    ['SI', 'Sinaloa'], ['SO', 'Sonora'], ['TB', 'Tabasco'], ['TM', 'Tamaulipas'], ['TL', 'Tlaxcala'],
    ['VE', 'Veracruz'], ['YU', 'Yucatán'], ['ZA', 'Zacatecas'],
].map(([codigo, nombre]) => ({ codigo, nombre }));
