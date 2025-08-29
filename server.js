'use strict';

const WebSocket = require('ws');
const http = require('http');

// === KONFIGURASI SERVER ===
const CONFIG = {
    host: 'localhost',
    port: 8080,
    server_name: 'Multiplayer Game Server',
    server_operator: 'Admin',
    server_motd: 'Selamat datang di server multiplayer!',
    max_clients: 100,
    ping_frequency: 10000,
    client_timeout: 25000,
    max_alias_length: 30,
    max_name_length: 100,
    client_id_digits: 4,
    ice_servers: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302'
    ]
};

// === STORAGE ===
let clients = [];
let games = {};
let clientIdCounter = 1000;

// === UTILITY FUNCTIONS ===
function generateClientId() {
    return (clientIdCounter++).toString();
}

function log(message, color = 'white') {
    const colors = {
        red: '\x1b[31m',
        green: '\x1b[32m',
        yellow: '\x1b[33m',
        blue: '\x1b[34m',
        magenta: '\x1b[35m',
        cyan: '\x1b[36m',
        white: '\x1b[37m',
        reset: '\x1b[0m'
    };
    
    const timestamp = new Date().toLocaleTimeString();
    console.log(`${colors[color]}[${timestamp}] ${message}${colors.reset}`);
}

function findClientByAlias(alias) {
    return clients.find(client => 
        client.isLoggedIn && 
        client.alias.toLowerCase() === alias.toLowerCase()
    );
}

function sendError(client, message) {
    client.send({
        message: 'error',
        details: message
    });
}

// === CLIENT CLASS ===
class Client {
    constructor(ws) {
        this.ws = ws;
        this.id = generateClientId();
        this.alias = '';
        this.isLoggedIn = false;
        this.currentRoom = null;
        this.isHost = false;
        this.lastActivity = Date.now();
        this.messageCount = 0;
        
        // Bind WebSocket events
        this.ws.on('message', this.handleMessage.bind(this));
        this.ws.on('close', this.handleDisconnect.bind(this));
        this.ws.on('pong', this.handlePong.bind(this));
        
        clients.push(this);
        log(`Client ${this.id} connected (${clients.length} total)`, 'cyan');
        
        // Send welcome message
        this.send({
            message: 'welcome',
            protocolrev: 1,
            version: '1.0',
            name: CONFIG.server_name,
            operator: CONFIG.server_operator,
            motd: CONFIG.server_motd,
            clientid: this.id,
            ice_servers: CONFIG.ice_servers
        });
    }
    
    send(data) {
        if (this.ws.readyState === WebSocket.OPEN) {
            try {
                this.ws.send(JSON.stringify(data));
            } catch (error) {
                log(`Error sending to client ${this.id}: ${error}`, 'red');
                this.remove();
            }
        }
    }
    
    handleMessage(data) {
        this.lastActivity = Date.now();
        this.messageCount++;
        
        // Simple flood protection
        if (this.messageCount > 50) {
            log(`Client ${this.id} flooding, disconnecting`, 'red');
            this.remove();
            return;
        }
        
        try {
            const message = JSON.parse(data);
            this.processMessage(message);
        } catch (error) {
            log(`Protocol error from client ${this.id}: ${error}`, 'red');
            sendError(this, 'Protocol error');
            this.remove();
        }
    }
    
    processMessage(msg) {
        switch (msg.message) {
            case 'login':
                this.handleLogin(msg);
                break;
            case 'join':
                this.handleJoin(msg);
                break;
            case 'leave':
                this.handleLeave(msg);
                break;
            case 'icecandidate':
                this.handleIceCandidate(msg);
                break;
            case 'offer':
                this.handleOffer(msg);
                break;
            case 'answer':
                this.handleAnswer(msg);
                break;
            default:
                sendError(this, 'Unknown message type');
        }
    }
    
    handleLogin(msg) {
        if (this.isLoggedIn) {
            sendError(this, 'Already logged in');
            return;
        }
        
        if (!msg.alias || msg.alias.trim().length === 0) {
            sendError(this, 'Invalid alias');
            return;
        }
        
        let alias = msg.alias.trim().substring(0, CONFIG.max_alias_length);
        
        // Check if alias exists, add number if needed
        let finalAlias = alias;
        let counter = 2;
        while (findClientByAlias(finalAlias)) {
            finalAlias = alias + counter;
            counter++;
        }
        
        this.alias = finalAlias;
        this.isLoggedIn = true;
        
        this.send({
            message: 'login-ok',
            alias: this.alias
        });
        
        log(`Client ${this.id} logged in as '${this.alias}'`, 'green');
    }
    
    handleJoin(msg) {
        if (!this.isLoggedIn) {
            sendError(this, 'Not logged in');
            return;
        }
        
        if (this.currentRoom) {
            sendError(this, 'Already in a room');
            return;
        }
        
        const gameName = msg.game || 'default';
        const instanceName = msg.instance || 'main';
        const roomName = msg.room || 'room1';
        
        // Get or create game
        if (!games[gameName]) {
            games[gameName] = {};
        }
        
        // Get or create instance
        if (!games[gameName][instanceName]) {
            games[gameName][instanceName] = {};
        }
        
        // Get or create room
        if (!games[gameName][instanceName][roomName]) {
            games[gameName][instanceName][roomName] = {
                name: roomName,
                clients: [],
                host: null,
                maxClients: msg.max_clients || 4
            };
        }
        
        const room = games[gameName][instanceName][roomName];
        
        // Check if room is full
        if (room.clients.length >= room.maxClients) {
            sendError(this, 'Room is full');
            return;
        }
        
        // Add client to room
        room.clients.push(this);
        this.currentRoom = room;
        
        // Set host if first player
        if (!room.host) {
            room.host = this;
            this.isHost = true;
            
            this.send({
                message: 'join-ok',
                game: gameName,
                instance: instanceName,
                room: roomName,
                host: true
            });
            
            log(`Client '${this.alias}' created and joined room ${gameName}/${instanceName}/${roomName} as host`, 'green');
        } else {
            this.isHost = false;
            
            // Notify host about new peer
            room.host.send({
                message: 'peer-joined',
                peerid: this.id,
                peeralias: this.alias
            });
            
            this.send({
                message: 'join-ok',
                game: gameName,
                instance: instanceName,
                room: roomName,
                host: false,
                hostid: room.host.id,
                hostalias: room.host.alias
            });
            
            log(`Client '${this.alias}' joined room ${gameName}/${instanceName}/${roomName} as peer`, 'green');
        }
    }
    
    handleLeave(msg) {
        if (!this.isLoggedIn) {
            sendError(this, 'Not logged in');
            return;
        }
        
        if (!this.currentRoom) {
            sendError(this, 'Not in a room');
            return;
        }
        
        this.leaveRoom();
        this.send({
            message: 'leave-ok'
        });
        
        log(`Client '${this.alias}' left room`, 'yellow');
    }
    
    handleIceCandidate(msg) {
        if (!this.currentRoom) {
            sendError(this, 'Not in a room');
            return;
        }
        
        const targetClient = this.currentRoom.clients.find(c => c.id === msg.toclientid);
        if (targetClient) {
            targetClient.send({
                message: 'icecandidate',
                from: this.id,
                icecandidate: msg.icecandidate
            });
        } else {
            sendError(this, 'Target client not found');
        }
    }
    
    handleOffer(msg) {
        if (!this.currentRoom || !this.isHost) {
            sendError(this, 'Must be host to send offers');
            return;
        }
        
        const targetClient = this.currentRoom.clients.find(c => c.id === msg.toclientid);
        if (targetClient) {
            targetClient.send({
                message: 'offer',
                from: this.id,
                offer: msg.offer
            });
        } else {
            sendError(this, 'Target client not found');
        }
    }
    
    handleAnswer(msg) {
        if (!this.currentRoom || this.isHost) {
            sendError(this, 'Peers send answers, not hosts');
            return;
        }
        
        const targetClient = this.currentRoom.clients.find(c => c.id === msg.toclientid);
        if (targetClient) {
            targetClient.send({
                message: 'answer',
                from: this.id,
                answer: msg.answer
            });
        } else {
            sendError(this, 'Target client not found');
        }
    }
    
    leaveRoom() {
        if (!this.currentRoom) return;
        
        const room = this.currentRoom;
        const roomClients = room.clients;
        
        // Remove from room
        const index = roomClients.indexOf(this);
        if (index > -1) {
            roomClients.splice(index, 1);
        }
        
        // If was host, promote someone else or close room
        if (this.isHost) {
            if (roomClients.length > 0) {
                // Promote first remaining client to host
                const newHost = roomClients[0];
                newHost.isHost = true;
                room.host = newHost;
                
                // Notify all clients about new host
                roomClients.forEach(client => {
                    client.send({
                        message: 'host-changed',
                        newhostid: newHost.id,
                        newhostalias: newHost.alias
                    });
                });
                
                log(`Host transferred to '${newHost.alias}'`, 'yellow');
            } else {
                // Room is empty, can be cleaned up later
                room.host = null;
            }
        }
        
        this.currentRoom = null;
        this.isHost = false;
    }
    
    handlePong() {
        // Client responded to ping
    }
    
    handleDisconnect() {
        this.leaveRoom();
        
        const index = clients.indexOf(this);
        if (index > -1) {
            clients.splice(index, 1);
        }
        
        log(`Client '${this.alias}' (${this.id}) disconnected (${clients.length} remaining)`, 'magenta');
    }
    
    remove() {
        if (this.ws.readyState === WebSocket.OPEN) {
            this.ws.close();
        }
        this.handleDisconnect();
    }
}

// === HTTP SERVER ===
const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`
        <h2>${CONFIG.server_name}</h2>
        <p>${CONFIG.server_motd}</p>
        <p>Connected clients: ${clients.length}</p>
        <p>WebSocket endpoint: ws://${CONFIG.host}:${CONFIG.port}</p>
    `);
});

// === WEBSOCKET SERVER ===
const wss = new WebSocket.Server({
    server: server,
    verifyClient: (info) => {
        // Check protocol
        const protocol = info.req.headers['sec-websocket-protocol'];
        if (!protocol || !protocol.includes('c2multiplayer')) {
            log('Client rejected: invalid protocol', 'red');
            return false;
        }
        
        // Check if server is full
        if (clients.length >= CONFIG.max_clients) {
            log('Client rejected: server full', 'red');
            return false;
        }
        
        return true;
    }
});

wss.on('connection', (ws) => {
    new Client(ws);
});

// === PERIODIC TASKS ===
setInterval(() => {
    const now = Date.now();
    
    // Reset message counters
    clients.forEach(client => {
        client.messageCount = 0;
    });
    
    // Check for timeouts and send pings
    clients.slice().forEach(client => {
        // Remove inactive clients
        if (now - client.lastActivity > CONFIG.client_timeout) {
            log(`Client '${client.alias}' timed out`, 'yellow');
            client.remove();
            return;
        }
        
        // Send ping
        if (client.ws.readyState === WebSocket.OPEN) {
            try {
                client.ws.ping();
            } catch (error) {
                log(`Error pinging client ${client.id}`, 'red');
                client.remove();
            }
        }
    });
    
    // Clean up empty rooms
    Object.keys(games).forEach(gameName => {
        Object.keys(games[gameName]).forEach(instanceName => {
            Object.keys(games[gameName][instanceName]).forEach(roomName => {
                const room = games[gameName][instanceName][roomName];
                if (room.clients.length === 0) {
                    delete games[gameName][instanceName][roomName];
                }
            });
            
            if (Object.keys(games[gameName][instanceName]).length === 0) {
                delete games[gameName][instanceName];
            }
        });
        
        if (Object.keys(games[gameName]).length === 0) {
            delete games[gameName];
        }
    });
    
}, 5000);

// === START SERVER ===
function startServer() {
    console.log('*'.repeat(50));
    console.log(`🎮 ${CONFIG.server_name} v1.0`);
    console.log('*'.repeat(50));
    
    server.listen(CONFIG.port, CONFIG.host, () => {
        log(`🚀 Server running on ws://${CONFIG.host}:${CONFIG.port}`, 'green');
        log(`📊 Max clients: ${CONFIG.max_clients}`, 'cyan');
        log(`⚡ Ready for connections!`, 'green');
    });
}

// Handle graceful shutdown
process.on('SIGINT', () => {
    log('\n🛑 Shutting down server...', 'yellow');
    
    // Close all client connections
    clients.forEach(client => {
        client.send({ message: 'server-shutdown' });
        client.remove();
    });
    
    server.close(() => {
        log('✅ Server shut down successfully', 'green');
        process.exit(0);
    });
});

// Start the server
startServer();
