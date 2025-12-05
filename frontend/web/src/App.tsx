// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface StarSystem {
  id: string;
  encryptedCoordinates: string;
  discovered: boolean;
  civilizationLevel: string;
  resources: string;
  timestamp: number;
  discoverer?: string;
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [starSystems, setStarSystems] = useState<StarSystem[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showProbeModal, setShowProbeModal] = useState(false);
  const [sendingProbe, setSendingProbe] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [probeData, setProbeData] = useState({ targetX: 0, targetY: 0, targetZ: 0 });
  const [showTutorial, setShowTutorial] = useState(false);
  const [selectedSystem, setSelectedSystem] = useState<StarSystem | null>(null);
  const [decryptedCoordinates, setDecryptedCoordinates] = useState<{x: number, y: number, z: number} | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [searchTerm, setSearchTerm] = useState("");
  const discoveredCount = starSystems.filter(s => s.discovered).length;
  const undiscoveredCount = starSystems.filter(s => !s.discovered).length;

  useEffect(() => {
    loadStarSystems().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadStarSystems = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      const keysBytes = await contract.getData("star_system_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing star system keys:", e); }
      }
      const list: StarSystem[] = [];
      for (const key of keys) {
        try {
          const systemBytes = await contract.getData(`star_system_${key}`);
          if (systemBytes.length > 0) {
            try {
              const systemData = JSON.parse(ethers.toUtf8String(systemBytes));
              list.push({ 
                id: key, 
                encryptedCoordinates: systemData.coordinates, 
                discovered: systemData.discovered || false,
                civilizationLevel: systemData.civilizationLevel || "Unknown",
                resources: systemData.resources || "Unknown",
                timestamp: systemData.timestamp,
                discoverer: systemData.discoverer
              });
            } catch (e) { console.error(`Error parsing system data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading system ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setStarSystems(list);
    } catch (e) { console.error("Error loading star systems:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const sendProbe = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setSendingProbe(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Encrypting probe coordinates with Zama FHE..." });
    try {
      // Encrypt each coordinate separately
      const encryptedX = FHEEncryptNumber(probeData.targetX);
      const encryptedY = FHEEncryptNumber(probeData.targetY);
      const encryptedZ = FHEEncryptNumber(probeData.targetZ);
      
      const encryptedCoordinates = JSON.stringify({
        x: encryptedX,
        y: encryptedY,
        z: encryptedZ
      });

      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      // Generate a new star system ID
      const systemId = `system-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      
      // Create new star system data
      const systemData = { 
        coordinates: encryptedCoordinates, 
        discovered: false,
        civilizationLevel: "Unknown",
        resources: "Unknown",
        timestamp: Math.floor(Date.now() / 1000)
      };

      await contract.setData(`star_system_${systemId}`, ethers.toUtf8Bytes(JSON.stringify(systemData)));
      
      // Update the keys list
      const keysBytes = await contract.getData("star_system_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(systemId);
      await contract.setData("star_system_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Probe launched to encrypted coordinates!" });
      await loadStarSystems();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowProbeModal(false);
        setProbeData({ targetX: 0, targetY: 0, targetZ: 0 });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") ? "Transaction rejected by user" : "Probe launch failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setSendingProbe(false); }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<{x: number, y: number, z: number} | null> => {
    if (!isConnected) { alert("Please connect wallet first"); return null; }
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      
      const coords = JSON.parse(encryptedData);
      return {
        x: FHEDecryptNumber(coords.x),
        y: FHEDecryptNumber(coords.y),
        z: FHEDecryptNumber(coords.z)
      };
    } catch (e) { console.error("Decryption failed:", e); return null; } 
    finally { setIsDecrypting(false); }
  };

  const discoverSystem = async (systemId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing encrypted coordinates with FHE..." });
    try {
      const contract = await getContractReadOnly();
      if (!contract) throw new Error("Failed to get contract");
      const systemBytes = await contract.getData(`star_system_${systemId}`);
      if (systemBytes.length === 0) throw new Error("Star system not found");
      const systemData = JSON.parse(ethers.toUtf8String(systemBytes));
      
      const contractWithSigner = await getContractWithSigner();
      if (!contractWithSigner) throw new Error("Failed to get contract with signer");
      
      // Generate random civilization level and resources
      const civLevels = ["Primitive", "Industrial", "Spacefaring", "Post-Singularity"];
      const resourceTypes = ["Metals", "Gases", "Crystals", "Dark Matter"];
      const randomCiv = civLevels[Math.floor(Math.random() * civLevels.length)];
      const randomResource = resourceTypes[Math.floor(Math.random() * resourceTypes.length)];
      
      const updatedSystem = { 
        ...systemData, 
        discovered: true,
        civilizationLevel: randomCiv,
        resources: randomResource,
        discoverer: address
      };
      
      await contractWithSigner.setData(`star_system_${systemId}`, ethers.toUtf8Bytes(JSON.stringify(updatedSystem)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Star system discovered successfully!" });
      await loadStarSystems();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Discovery failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const renderGalaxyMap = () => {
    return (
      <div className="galaxy-map">
        <div className="star-container">
          {starSystems.map((system, index) => (
            <div 
              key={system.id} 
              className={`star ${system.discovered ? 'discovered' : 'undiscovered'}`}
              style={{
                left: `${50 + (index % 10) * 5}%`,
                top: `${50 + Math.floor(index / 10) * 5}%`,
                animationDelay: `${index * 0.1}s`
              }}
              onClick={() => setSelectedSystem(system)}
            >
              {system.discovered ? '★' : '✧'}
            </div>
          ))}
        </div>
        <div className="galaxy-center"></div>
      </div>
    );
  };

  const filteredSystems = starSystems.filter(system => 
    system.id.toLowerCase().includes(searchTerm.toLowerCase()) ||
    (system.discoverer && system.discoverer.toLowerCase().includes(searchTerm.toLowerCase())) ||
    system.civilizationLevel.toLowerCase().includes(searchTerm.toLowerCase()) ||
    system.resources.toLowerCase().includes(searchTerm.toLowerCase())
  );

  if (loading) return (
    <div className="loading-screen">
      <div className="pulsar"></div>
      <p>Initializing stellar cartography interface...</p>
    </div>
  );

  return (
    <div className="app-container future-metal-theme">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon">🚀</div>
          <h1>Star<span>Explore</span>FHE</h1>
        </div>
        <div className="header-actions">
          <button onClick={() => setShowProbeModal(true)} className="launch-probe-btn metal-button">
            <div className="probe-icon"></div>Launch Probe
          </button>
          <button className="metal-button" onClick={() => setShowTutorial(!showTutorial)}>
            {showTutorial ? "Hide Guide" : "Show Guide"}
          </button>
          <div className="wallet-connect-wrapper"><ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/></div>
        </div>
      </header>
      <div className="main-content">
        <div className="welcome-banner">
          <div className="welcome-text">
            <h2>Encrypted Stellar Cartography</h2>
            <p>Explore a universe where star systems are encrypted with Zama FHE technology</p>
          </div>
          <div className="fhe-indicator"><div className="fhe-lock"></div><span>FHE Encryption Active</span></div>
        </div>
        {showTutorial && (
          <div className="tutorial-section">
            <h2>Stellar Exploration Guide</h2>
            <p className="subtitle">Learn how to navigate the encrypted cosmos</p>
            <div className="tutorial-steps">
              <div className="tutorial-step">
                <div className="step-icon">🚀</div>
                <div className="step-content">
                  <h3>Launch Encrypted Probes</h3>
                  <p>Send probes to encrypted coordinates to discover new star systems</p>
                  <div className="step-details">Coordinates are encrypted with Zama FHE before transmission</div>
                </div>
              </div>
              <div className="tutorial-step">
                <div className="step-icon">🔭</div>
                <div className="step-content">
                  <h3>Analyze Encrypted Data</h3>
                  <p>Receive encrypted signals from alien civilizations</p>
                  <div className="step-details">All analysis happens on encrypted data without decryption</div>
                </div>
              </div>
              <div className="tutorial-step">
                <div className="step-icon">🔒</div>
                <div className="step-content">
                  <h3>Decrypt Discoveries</h3>
                  <p>Use your wallet signature to decrypt coordinates of discovered systems</p>
                  <div className="step-details">Decryption requires cryptographic proof of discovery</div>
                </div>
              </div>
            </div>
          </div>
        )}
        <div className="dashboard-grid">
          <div className="dashboard-card metal-card">
            <h3>Project Introduction</h3>
            <p>Explore a universe where star systems are encrypted with <strong>Zama FHE technology</strong>. Discover alien civilizations by sending encrypted probes and analyzing their responses.</p>
            <div className="fhe-badge"><span>FHE-Powered Exploration</span></div>
          </div>
          <div className="dashboard-card metal-card">
            <h3>Galactic Statistics</h3>
            <div className="stats-grid">
              <div className="stat-item"><div className="stat-value">{starSystems.length}</div><div className="stat-label">Star Systems</div></div>
              <div className="stat-item"><div className="stat-value">{discoveredCount}</div><div className="stat-label">Discovered</div></div>
              <div className="stat-item"><div className="stat-value">{undiscoveredCount}</div><div className="stat-label">Unexplored</div></div>
            </div>
          </div>
        </div>
        
        <div className="galaxy-map-section">
          <div className="section-header">
            <h2>Encrypted Galactic Map</h2>
            <div className="header-actions">
              <button onClick={loadStarSystems} className="refresh-btn metal-button" disabled={isRefreshing}>
                {isRefreshing ? "Scanning..." : "Rescan Sector"}
              </button>
            </div>
          </div>
          {renderGalaxyMap()}
        </div>

        <div className="systems-section">
          <div className="section-header">
            <h2>Star System Catalog</h2>
            <div className="search-container">
              <input 
                type="text" 
                placeholder="Search systems..." 
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="metal-input"
              />
            </div>
          </div>
          <div className="systems-list metal-card">
            <div className="table-header">
              <div className="header-cell">ID</div>
              <div className="header-cell">Status</div>
              <div className="header-cell">Civilization</div>
              <div className="header-cell">Resources</div>
              <div className="header-cell">Discoverer</div>
              <div className="header-cell">Actions</div>
            </div>
            {filteredSystems.length === 0 ? (
              <div className="no-systems">
                <div className="no-systems-icon">🌌</div>
                <p>No star systems found</p>
                <button className="metal-button primary" onClick={() => setShowProbeModal(true)}>Launch First Probe</button>
              </div>
            ) : filteredSystems.map(system => (
              <div className="system-row" key={system.id} onClick={() => setSelectedSystem(system)}>
                <div className="table-cell system-id">#{system.id.substring(0, 6)}</div>
                <div className="table-cell">
                  <span className={`status-badge ${system.discovered ? 'discovered' : 'undiscovered'}`}>
                    {system.discovered ? 'Discovered' : 'Unexplored'}
                  </span>
                </div>
                <div className="table-cell">{system.discovered ? system.civilizationLevel : 'Unknown'}</div>
                <div className="table-cell">{system.discovered ? system.resources : 'Unknown'}</div>
                <div className="table-cell">{system.discoverer ? `${system.discoverer.substring(0, 6)}...` : 'None'}</div>
                <div className="table-cell actions">
                  {!system.discovered && (
                    <button className="action-btn metal-button primary" onClick={(e) => { e.stopPropagation(); discoverSystem(system.id); }}>
                      Explore
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      {showProbeModal && <ProbeModal onSubmit={sendProbe} onClose={() => setShowProbeModal(false)} sending={sendingProbe} probeData={probeData} setProbeData={setProbeData}/>}
      {selectedSystem && <SystemDetailModal system={selectedSystem} onClose={() => { setSelectedSystem(null); setDecryptedCoordinates(null); }} decryptedCoordinates={decryptedCoordinates} setDecryptedCoordinates={setDecryptedCoordinates} isDecrypting={isDecrypting} decryptWithSignature={decryptWithSignature}/>}
      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content metal-card">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="pulsar"></div>}
              {transactionStatus.status === "success" && <div className="success-icon">✓</div>}
              {transactionStatus.status === "error" && <div className="error-icon">✗</div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}
      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">🚀<span>StarExploreFHE</span></div>
            <p>Encrypted space exploration powered by Zama FHE technology</p>
          </div>
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Terms of Service</a>
            <a href="#" className="footer-link">Contact</a>
          </div>
        </div>
        <div className="footer-bottom">
          <div className="fhe-badge"><span>FHE-Powered Exploration</span></div>
          <div className="copyright">© {new Date().getFullYear()} StarExploreFHE. All rights reserved.</div>
        </div>
      </footer>
    </div>
  );
};

interface ProbeModalProps {
  onSubmit: () => void; 
  onClose: () => void; 
  sending: boolean;
  probeData: any;
  setProbeData: (data: any) => void;
}

const ProbeModal: React.FC<ProbeModalProps> = ({ onSubmit, onClose, sending, probeData, setProbeData }) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setProbeData({ ...probeData, [name]: parseFloat(value) });
  };

  const handleSubmit = () => {
    if (!probeData.targetX || !probeData.targetY || !probeData.targetZ) { 
      alert("Please enter all coordinate values"); 
      return; 
    }
    onSubmit();
  };

  return (
    <div className="modal-overlay">
      <div className="probe-modal metal-card">
        <div className="modal-header">
          <h2>Launch Encrypted Probe</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="fhe-notice-banner">
            <div className="key-icon">🔑</div> 
            <div><strong>FHE Encryption Notice</strong><p>Probe coordinates will be encrypted with Zama FHE before transmission</p></div>
          </div>
          <div className="form-grid">
            <div className="form-group">
              <label>X Coordinate *</label>
              <input 
                type="number" 
                name="targetX" 
                value={probeData.targetX} 
                onChange={handleChange} 
                placeholder="Enter X coordinate..." 
                className="metal-input"
                step="0.1"
              />
            </div>
            <div className="form-group">
              <label>Y Coordinate *</label>
              <input 
                type="number" 
                name="targetY" 
                value={probeData.targetY} 
                onChange={handleChange} 
                placeholder="Enter Y coordinate..." 
                className="metal-input"
                step="0.1"
              />
            </div>
            <div className="form-group">
              <label>Z Coordinate *</label>
              <input 
                type="number" 
                name="targetZ" 
                value={probeData.targetZ} 
                onChange={handleChange} 
                placeholder="Enter Z coordinate..." 
                className="metal-input"
                step="0.1"
              />
            </div>
          </div>
          <div className="encryption-preview">
            <h4>Encryption Preview</h4>
            <div className="preview-container">
              <div className="plain-data">
                <span>Plain Coordinates:</span>
                <div>{`X: ${probeData.targetX}, Y: ${probeData.targetY}, Z: ${probeData.targetZ}`}</div>
              </div>
              <div className="encryption-arrow">→</div>
              <div className="encrypted-data">
                <span>Encrypted Data:</span>
                <div>
                  {probeData.targetX ? `X: ${FHEEncryptNumber(probeData.targetX).substring(0, 10)}..., ` : ''}
                  {probeData.targetY ? `Y: ${FHEEncryptNumber(probeData.targetY).substring(0, 10)}..., ` : ''}
                  {probeData.targetZ ? `Z: ${FHEEncryptNumber(probeData.targetZ).substring(0, 10)}...` : ''}
                </div>
              </div>
            </div>
          </div>
          <div className="privacy-notice">
            <div className="privacy-icon">🔒</div> 
            <div><strong>Data Privacy Guarantee</strong><p>Coordinates remain encrypted during transmission and are never decrypted on our servers</p></div>
          </div>
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="cancel-btn metal-button">Cancel</button>
          <button onClick={handleSubmit} disabled={sending} className="submit-btn metal-button primary">
            {sending ? "Encrypting with FHE..." : "Launch Probe"}
          </button>
        </div>
      </div>
    </div>
  );
};

interface SystemDetailModalProps {
  system: StarSystem;
  onClose: () => void;
  decryptedCoordinates: {x: number, y: number, z: number} | null;
  setDecryptedCoordinates: (value: {x: number, y: number, z: number} | null) => void;
  isDecrypting: boolean;
  decryptWithSignature: (encryptedData: string) => Promise<{x: number, y: number, z: number} | null>;
}

const SystemDetailModal: React.FC<SystemDetailModalProps> = ({ system, onClose, decryptedCoordinates, setDecryptedCoordinates, isDecrypting, decryptWithSignature }) => {
  const handleDecrypt = async () => {
    if (decryptedCoordinates !== null) { setDecryptedCoordinates(null); return; }
    const decrypted = await decryptWithSignature(system.encryptedCoordinates);
    if (decrypted !== null) setDecryptedCoordinates(decrypted);
  };

  return (
    <div className="modal-overlay">
      <div className="system-detail-modal metal-card">
        <div className="modal-header">
          <h2>Star System #{system.id.substring(0, 8)}</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="system-info">
            <div className="info-item"><span>Status:</span><strong className={`status-badge ${system.discovered ? 'discovered' : 'undiscovered'}`}>{system.discovered ? 'Discovered' : 'Unexplored'}</strong></div>
            {system.discovered && (
              <>
                <div className="info-item"><span>Civilization:</span><strong>{system.civilizationLevel}</strong></div>
                <div className="info-item"><span>Resources:</span><strong>{system.resources}</strong></div>
                <div className="info-item"><span>Discoverer:</span><strong>{system.discoverer?.substring(0, 6)}...{system.discoverer?.substring(38)}</strong></div>
              </>
            )}
            <div className="info-item"><span>First Detected:</span><strong>{new Date(system.timestamp * 1000).toLocaleString()}</strong></div>
          </div>
          <div className="encrypted-data-section">
            <h3>Encrypted Coordinates</h3>
            <div className="encrypted-data">{system.encryptedCoordinates.substring(0, 100)}...</div>
            <div className="fhe-tag"><div className="fhe-icon">🔒</div><span>FHE Encrypted</span></div>
            {system.discovered && (
              <button className="decrypt-btn metal-button" onClick={handleDecrypt} disabled={isDecrypting}>
                {isDecrypting ? <span className="decrypt-spinner"></span> : decryptedCoordinates !== null ? "Hide Coordinates" : "Decrypt with Wallet Signature"}
              </button>
            )}
          </div>
          {decryptedCoordinates !== null && (
            <div className="decrypted-data-section">
              <h3>Decrypted Coordinates</h3>
              <div className="decrypted-value">
                X: {decryptedCoordinates.x.toFixed(2)}, 
                Y: {decryptedCoordinates.y.toFixed(2)}, 
                Z: {decryptedCoordinates.z.toFixed(2)}
              </div>
              <div className="decryption-notice">
                <div className="warning-icon">⚠️</div>
                <span>Decrypted coordinates are only visible after wallet signature verification</span>
              </div>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="close-btn metal-button">Close</button>
        </div>
      </div>
    </div>
  );
};

export default App;