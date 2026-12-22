import type { CapacitorConfig } from '@capacitor/cli';
import { APP_NAME } from './src/branding';

// appId resta invariato anche dopo rebranding: aggiornamenti e dati compatibili.
const config: CapacitorConfig = { appId: 'app.sedici.rap', appName: APP_NAME, webDir: 'dist', plugins: { CapacitorHttp: { enabled: true } } };
export default config;
