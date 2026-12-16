/* eslint-disable no-console */
'use strict';

const cors = require('cors');
const isDocker = require('is-docker')();
const fetchRequest = require('./fetchRequest');

const DOCKER_PROXY_SERVER_PORT = 3032;
const DOCKER_PROXY_VERSION = 1.00;
const DOCKER_API_VERSION = '1.40';

console.log('DockerProxyServer: os.userInfo:', require('os').userInfo());

/**
 * Provides webserver interface to communicate with the docker socket.
 * Clients running in browser can load {@link DockerProxyServer}
 * to use this interface.
*/
class DockerProxyServer {
  constructor(port) {
    this._serverPort = port || DOCKER_PROXY_SERVER_PORT;
    this._containerId = null;
    this._server = null;
    this._instanceLabel = 'dockerProxy' + (new Date()).toISOString();
  }

  /**
   * stops the server
   */
  stopServer() {
    if (this._server) {
      this._server.close();
      this._server = null;
    }
  }


  /**
   * starts the webserver server, and starts listening for incoming requests.
   */
  async startServer() {
    this._originalNetworks = await this._getCurrentNetworks();
    const express = require('express');
    const app = express();
    app.use(cors());
    let requestNumber = 0;
    [
      { endpoint: '/version', handleRequest: '_version' },
      { endpoint: '/isDocker', handleRequest: '_isDocker' },
      { endpoint: '/blockIpRanges/:protocols/:ipRanges', handleRequest: '_blockIpRanges' },
      { endpoint: '/unblockIpRanges/:protocols/:ipRanges', handleRequest: '_unblockIpRanges' },
      { endpoint: '/blockUdp', handleRequest: '_blockUdp' },
      { endpoint: '/unblockUdp', handleRequest: '_unblockUdp' },
      { endpoint: '/addNetem/:delay/:jitter/:loss', handleRequest: '_addNetem' },
      { endpoint: '/removeNetem', handleRequest: '_removeNetem' },
      { endpoint: '/getCurrentContainerId', handleRequest: '_getCurrentContainerId' },
      { endpoint: '/getContainers', handleRequest: '_getContainers' },
      { endpoint: '/getActiveInterface', handleRequest: '_getActiveInterface' },
      { endpoint: '/disconnect/:networkId', handleRequest: '_disconnectFromNetwork' },
      { endpoint: '/disconnectFromAllNetworks', handleRequest: '_disconnectFromAllNetworks' },
      { endpoint: '/connect/:networkId', handleRequest: '_connectToNetwork' },
      { endpoint: '/createNetwork/:networkName', handleRequest: '_createNetwork' },
      { endpoint: '/resetNetwork', handleRequest: '_resetNetwork' },
      { endpoint: '/inspectCurrentContainer', handleRequest: '_inspectCurrentContainer' },
      { endpoint: '/connectToDefaultNetwork', handleRequest: '_connectToDefaultNetwork' },
      { endpoint: '/getAllNetworks', handleRequest: '_getAllNetworks' },
      { endpoint: '/getCurrentNetworks', handleRequest: '_getCurrentNetworks' },
    ].forEach(({ endpoint, handleRequest }) => {
      app.get(endpoint, async ({ params }, res, next) => {
        const thisRequestNumber = requestNumber++;
        const logPrefix = `DockerProxyServer [${thisRequestNumber}]: `;
        console.log(logPrefix + 'Executing: ', endpoint, params);
        try {
          const data = await this[handleRequest](params);
          console.log(logPrefix + 'Done executing: ', endpoint, params);
          return res.send(data);
        } catch (err) {
          console.error(logPrefix + 'Error executing: ', endpoint, params);
          return next(err);
        }
      });
    });

    return new Promise((resolve, reject) => {
      this._server = app.listen(this._serverPort, () => {
        console.log(`DockerProxyServer listening on port ${this._serverPort}!`);
        resolve();
      });
      this._server.once('error', reject);
    });
  }

  _ipTables(modifier, target, protocols, ipRanges) {
    const iptableCommands = [];

    ipRanges.forEach(ipRange =>
      [['INPUT', 'src'], ['OUTPUT', 'dst']].forEach(([chain, direction]) =>
        protocols.forEach(protocol =>
          iptableCommands.push(
            'sudo iptables'
            + ` --${modifier} ${chain}`
            + ` --protocol ${protocol}`
            + ' --match iprange'
            + ` --${direction}-range ${ipRange}`
            + ` --jump ${target}`
          )
        )));

    return this._runCommand(iptableCommands.join(' && '));
  }

  // block the given IP address ranges
  _blockIpRanges({ ipRanges, protocols }) {
    return this._ipTables(
      'append',
      'DROP',
      protocols.split(','),
      ipRanges.split(','));
  }

  // unblock the given IP address ranges
  _unblockIpRanges({ ipRanges, protocols }) {
    return this._ipTables(
      'delete',
      'DROP',
      protocols.split(','),
      ipRanges.split(','));
  }

  // drops UDP other than DNS and loopback, so that media falls back to TCP or TLS
  _udpRules(modifier) {
    return [
      `sudo iptables --${modifier} OUTPUT --protocol udp ! --out-interface lo ! --destination-port 53 --jump DROP`,
      `sudo iptables --${modifier} INPUT --protocol udp ! --in-interface lo ! --source-port 53 --jump DROP`
    ];
  }

  _blockUdp() {
    return this._runCommand(this._udpRules('insert').join(' && '));
  }

  // NOTE: Deletes each rule on its own and ignores a missing one, so that this
  // also undoes a block that was only partly applied.
  _unblockUdp() {
    return this._runCommand(this._udpRules('delete').map(rule => `(${rule} || true)`).join(' && '));
  }

  // delays (in ms, with jitter) and drops (in percent) the packets that leave the
  // active interface; netem does not affect incoming packets
  async _addNetem({ delay, jitter, loss }) {
    const values = [delay, jitter, loss].map(Number);
    const [delayMs, jitterMs, lossPercent] = values;
    if (!values.every(value => Number.isFinite(value) && value >= 0) || lossPercent > 100) {
      throw new Error(`Invalid netem parameters: ${delay}, ${jitter}, ${loss}`);
    }
    const activeInterface = await this._getNetemInterface();
    if (!activeInterface) {
      throw new Error('No default route to add netem to');
    }
    return this._runCommand(`sudo tc qdisc replace dev ${activeInterface} root netem delay ${delayMs}ms ${jitterMs}ms loss ${lossPercent}%`);
  }

  // NOTE: Does nothing when netem is not set, so that this can always run.
  // Disconnecting from a network also removes netem, along with the interface.
  async _removeNetem() {
    const activeInterface = await this._getNetemInterface();
    if (!activeInterface) {
      return;
    }
    const qdisc = await this._runCommand(`tc qdisc show dev ${activeInterface} root`);
    if (/\bnetem\b/.test(qdisc)) {
      await this._runCommand(`sudo tc qdisc del dev ${activeInterface} root`);
    }
  }

  // returns the interface of the first default route, or '' when there is none
  async _getNetemInterface() {
    const output = await this._runCommand('ip route show default | awk \'NR==1{print $5}\'');
    return output.trim();
  }

  // resets network to default state
  async _resetNetwork() {
    try {
      await this._disconnectFromAllNetworks();
      await this._connectToDefaultNetwork();
      await this._pruneNetworks();
    } catch (err) {
      console.error('Error in _resetNetwork:', err);
    }
  }

  // removes all unused networks (created by this instance)
  _pruneNetworks() {
    const filters = encodeURIComponent(JSON.stringify({
      label: { [this._instanceLabel]: true }
    }));
    return fetchRequest({
      socketPath: '/var/run/docker.sock',
      path: `/v${DOCKER_API_VERSION}/networks/prune?filters=${filters}`,
      method: 'POST',
    });
  }

  _getCurrentContainerId() {
    if (!this._containerId) {
      // NOTE: Under cgroup v2, /proc/self/cgroup is just "0::/", so read the id
      // from the mounts that docker sets up, then fall back to cgroup v1 and to
      // the hostname, which docker sets to the short container id.
      const { readFileSync } = require('fs');
      const match = (file, pattern) => {
        try {
          const found = readFileSync(file, 'utf8').match(pattern);
          return found && found[1];
        } catch {
          return null;
        }
      };
      const hostname = require('os').hostname();
      const containerId = match('/proc/self/mountinfo', /\/containers\/([0-9a-f]{64})/)
        || match('/proc/self/cgroup', /pids:\/docker\/([0-9a-f]{64})/)
        || (/^[0-9a-f]{12}$/.test(hostname) ? hostname : '');
      this._containerId = containerId;
      return Promise.resolve({ containerId });
    }
    return Promise.resolve({ containerId: this._containerId });

  }

  async _getActiveInterface() {
    const cmd = 'ip route show default | grep default | awk \'{print $5}\'';
    const output = await this._runCommand(cmd);
    const activeInterface = output.replace('\n', '');
    return { activeInterface };
  }

  _getContainers() {
    return fetchRequest({
      socketPath: '/var/run/docker.sock',
      path: `/v${DOCKER_API_VERSION}/containers/json`,
      method: 'GET',
    });
  }

  async _inspectCurrentContainer() {
    const { containerId } = await this._getCurrentContainerId();
    return fetchRequest({
      socketPath: '/var/run/docker.sock',
      path: `/v${DOCKER_API_VERSION}/containers/${containerId}/json`,
      method: 'GET',
    });
  }

  _connectToDefaultNetwork() {
    const connectPromises = this._originalNetworks.map(({ Id }) => this._connectToNetwork({ networkId: Id }));
    return Promise.all(connectPromises);
  }

  _getAllNetworks() {
    return fetchRequest({
      socketPath: '/var/run/docker.sock',
      path: `/v${DOCKER_API_VERSION}/networks`,
      method: 'GET',
    });
  }

  async _connectToNetwork({ networkId }) {
    const { containerId } = await this._getCurrentContainerId();
    return this._internalConnectToNetwork({ networkId, containerId });
  }

  // returns Promise<[{ Name, Id }]>
  async _getCurrentNetworks() {
    const currentContainer = await this._inspectCurrentContainer();
    const networkNames = Object.keys(currentContainer.NetworkSettings.Networks);
    return networkNames.map(networkName => {
      return {
        Name: networkName,
        Id: currentContainer.NetworkSettings.Networks[networkName].NetworkID
      };
    });
  }

  async _disconnectFromAllNetworks() {
    const networks = await this._getCurrentNetworks();
    const disconnectPromises = networks.map(({ Id }) => this._disconnectFromNetwork({ networkId: Id }));
    return Promise.all(disconnectPromises);
  }

  async _disconnectFromNetwork({ networkId }) {
    const { containerId } = await this._getCurrentContainerId();
    return this._internalDisconnectFromNetwork({ networkId, containerId });
  }

  _createNetwork({ networkName }) {
    // Note: we tag the networks created by this instance of proxy
    // with a label, so that we can prune specific networks during cleanup.
    const instanceId = (new Date()).toDateString();
    const postData = JSON.stringify({
      'Name': networkName,
      'Labels': {
        'dockerProxy': instanceId,
        [this._instanceLabel]: instanceId,
      }
    });
    return fetchRequest({
      socketPath: '/var/run/docker.sock',
      path: `/v${DOCKER_API_VERSION}/networks/create`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': postData.length
      }
    }, postData);
  }

  _isDocker() {
    return Promise.resolve({ isDocker });
  }

  _version() {
    return Promise.resolve({ version: DOCKER_PROXY_VERSION });
  }

  _internalConnectToNetwork({ networkId, containerId }) {
    const postData = JSON.stringify({
      'Container': containerId,
    });

    return fetchRequest({
      socketPath: '/var/run/docker.sock',
      path: `/v${DOCKER_API_VERSION}/networks/${networkId}/connect`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': postData.length
      }
    }, postData);
  }

  _internalDisconnectFromNetwork({ networkId, containerId }) {
    const postData = JSON.stringify({
      'Container': containerId,
      'Force': false
    });
    return fetchRequest({
      socketPath: '/var/run/docker.sock',
      path: `/v${DOCKER_API_VERSION}/networks/${networkId}/disconnect`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': postData.length
      }
    }, postData);
  }

  async _runCommand(cmd) {
    await Promise.resolve();
    const { execSync } = require('child_process');
    const output = execSync(cmd);
    return output.toString();
  }
}

module.exports = DockerProxyServer;
