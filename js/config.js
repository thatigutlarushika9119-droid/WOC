export const GAME_CONFIG = {
  initialWorkers: 5,
  // Starting Home Food (Alpa) & Fast Food (Theta) allow building initial factories and Home
  initialAlpa: 400,
  initialTheta: 400,

  alpaLabel: 'Home Food',
  thetaLabel: 'Fast Food',

  workerSpawnSec: 3,

  exploreUnlockSec: 60,   // 1 minute: players can start exploring opponent side
  fullVisionSec: 180,     // 3 minutes: entire map becomes visible to everyone

  visionRadiusUnit: 78,
  visionRadiusBuilding: 96,

  soldierSpawnSec: 4,
  soldierCostAlpa: 20,    // 20 Home Food (Alpa) per soldier
  soldierCostTheta: 20,   // 20 Fast Food (Theta) per soldier

  buildings: {
    home: {
      id: 'home',
      name: 'Home',
      category: 'core',
      costAlpa: 200,
      costTheta: 200,
      baseBuildSec: 30, // 1 worker = 30s, 2 workers = 15s (30 / workers)
      desc: 'Spawns new workers (3s each). Tap Home after building.'
    },
    alpaFactory: {
      id: 'alpaFactory',
      name: 'Home Food Factory',
      category: 'core',
      costAlpa: 0,
      costTheta: 200,
      baseBuildSec: 15, // 1 worker = 15s (15 / workers)
      ratePerSec: 10,
      desc: 'Produces 10 Home Food every 1 second.'
    },
    thetaFactory: {
      id: 'thetaFactory',
      name: 'Fast Food Factory',
      category: 'core',
      costAlpa: 200,
      costTheta: 0,
      baseBuildSec: 15, // 1 worker = 15s (15 / workers)
      ratePerSec: 10,
      desc: 'Produces 10 Fast Food every 1 second.'
    },
    redFactory: {
      id: 'redFactory',
      name: 'Red Factory',
      category: 'military',
      armyType: 'red',
      armyColor: '#ff4757',
      costAlpa: 250,
      costTheta: 250,
      baseBuildSec: 20,
      requiresCoreAll: true,
      desc: 'Provides Red soldiers (20 Home Food + 20 Fast Food each).'
    },
    blueFactory: {
      id: 'blueFactory',
      name: 'Blue Factory',
      category: 'military',
      armyType: 'blue',
      armyColor: '#37a2ff',
      costAlpa: 250,
      costTheta: 250,
      baseBuildSec: 20,
      requiresCoreAll: true,
      desc: 'Provides Blue soldiers (20 Home Food + 20 Fast Food each).'
    },
    greenFactory: {
      id: 'greenFactory',
      name: 'Green Factory',
      category: 'military',
      armyType: 'green',
      armyColor: '#2ed573',
      costAlpa: 250,
      costTheta: 250,
      baseBuildSec: 20,
      requiresCoreAll: true,
      desc: 'Provides Green soldiers (20 Home Food + 20 Fast Food each).'
    }
  }
};
