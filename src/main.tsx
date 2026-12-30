import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {installSplitOriginFetchAdapter} from './lib/apiClient';
import {installVitePreloadErrorRecovery} from './lib/chunkRecovery';
import {ChunkErrorBoundary} from './components/ChunkErrorBoundary';

installSplitOriginFetchAdapter();
installVitePreloadErrorRecovery();

createRoot(document.getElementById('root')!).render(
  <ChunkErrorBoundary label="DORMEX">
    <App />
  </ChunkErrorBoundary>
);
