import net from 'node:net'; net.createServer().listen(27999,'127.0.0.1',()=>console.log('listening')); setTimeout(()=>process.exit(0),15000);
