module.exports = {
  apps: [
    {
      name: 'NiftyExitBot',
      script: 'bot.js',
      watch: false,
      autorestart: true,
      max_memory_restart: '200M',
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
