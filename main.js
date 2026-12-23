// Ventana de escritorio de PiroLab.
const { app, BrowserWindow, Menu, dialog } = require('electron');
const path = require('path');

if (!app.requestSingleInstanceLock()) app.quit(); // dos copias se pelearían por el puerto USB
else app.whenReady().then(open);
app.on('window-all-closed', () => app.quit());

function open() {
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 900, minHeight: 600, backgroundColor: '#0c0e13', show: false,
    icon: path.join(__dirname, 'app', 'icon.png'),
    webPreferences: { backgroundThrottling: false }, // no frenar el envío al minimizar
  });
  win.maximize();
  const wc = win.webContents, ses = wc.session;
  app.on('second-instance', () => { if (win.isMinimized()) win.restore(); win.focus(); });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', e => e.preventDefault());

  // Elegir el puerto USB: si solo hay uno, directo
  ses.on('select-serial-port', async (e, ports, _wc, done) => {
    e.preventDefault();
    const usb = ports.filter(p => p.vendorId);
    if (usb.length < 2) return done(usb[0]?.portId || '');
    const { response } = await dialog.showMessageBox(win, {
      message: '¿En qué puerto está la máquina?', cancelId: usb.length, noLink: true,
      buttons: [...usb.map(p => `${p.portName}${p.displayName ? ' · ' + p.displayName : ''}`), 'Cancelar'],
    });
    done(usb[response]?.portId || '');
  });

  // Cerrar con un trabajo en marcha: preguntar y parar antes la máquina
  let closing = false;
  win.on('close', async e => {
    e.preventDefault();
    if (closing) return;
    closing = true;
    // Si la ventana está colgada no contesta: se cierra igualmente
    const busy = await Promise.race([
      wc.executeJavaScript('window.pirolabBusy()').catch(() => false),
      new Promise(r => setTimeout(r, 2000, false)),
    ]);
    if (busy) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning', message: 'La máquina está trabajando', detail: 'Si cierras, el trabajo se detiene y no se puede continuar.',
        buttons: ['Seguir trabajando', 'Parar y cerrar'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response !== 1) { closing = false; return; }
      wc.executeJavaScript("document.getElementById('stop').click()").catch(() => {});
      await new Promise(r => setTimeout(r, 900)); // tiempo para que la parada llegue por USB
    }
    win.destroy();
  });

  win.loadFile(path.join(__dirname, 'app', 'index.html'));
}
