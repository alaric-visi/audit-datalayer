import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/familjen-grotesk';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './index.css';
import { DatalayerExplorer } from './app/DatalayerExplorer';

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <DatalayerExplorer />
    </React.StrictMode>,
);
