import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { FirebaseErrorBoundary } from './components/FirebaseErrorBoundary';
import { FirebaseProvider } from './components/FirebaseProvider';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <FirebaseErrorBoundary>
    <FirebaseProvider>
      <App />
    </FirebaseProvider>
  </FirebaseErrorBoundary>,
);
