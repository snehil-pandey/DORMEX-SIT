import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {installSplitOriginFetchAdapter} from './lib/apiClient';

installSplitOriginFetchAdapter();

createRoot(document.getElementById('root')!).render(<App />);
