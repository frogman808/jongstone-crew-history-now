import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AuthProvider } from './auth';
import { DemoBar } from './demo/DemoBar';
import './styles.css';

createRoot(document.getElementById('root')!).render(<AuthProvider><App /><DemoBar /></AuthProvider>);
