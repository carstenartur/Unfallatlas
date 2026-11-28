(() => {
  'use strict';
  if (window.L && typeof window.L.markerClusterGroup === 'function') return;
  if (!window.L || typeof window.L.map !== 'function') {
    throw new Error('Leaflet must load before MarkerCluster');
  }
  document.write('<link rel="stylesheet" href="https://unpkg.com/leaflet.markercluster@2.0.0/dist/MarkerCluster.Default.css" integrity="sha384-u100buNPLO8vkOwweENXaeYfG5j35gJ0Z44SlyRaFlxvmGzJthz7LUxQuZmEmKXy" crossorigin="anonymous">');
  document.write('<script src="https://unpkg.com/leaflet.markercluster@2.0.0/dist/leaflet.markercluster-global.js" integrity="sha384-8bSWi+BY0Ba1dHvZVweWcFgU3Q2L6cOqMlEbsJs6Sr3v2UYb7LJkgyM1SwOXCB00" crossorigin="anonymous"><\/script>');
})();
