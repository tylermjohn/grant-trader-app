# Grant Trader

A stock market-style trading game for predicting grantmaking decisions by Coefficient Giving, Manifund regranters, and the Survival and Flourishing Fund.

## Overview

Grant Trader allows users to test their grantmaking judgment by making predictions about future grants. The platform:

- Lists organizations that have received grants from Manifund, CG, and SFF
- Displays historical grant data including amounts and dates
- Allows users to predict how much funding organizations will receive in future years
- Tracks prediction accuracy with detailed metrics and visualizations
- Automatically scrapes grant data to keep information current

## Features

- **Stock Market-Style Interface**: Browse organizations like stocks, with funding data replacing market metrics
- **Historical Grant Data**: View complete grant history for each organization
- **Prediction System**: Make predictions about future grant amounts by organization and year
- **User Profiles**: Track your prediction accuracy with charts and statistics
- **Leaderboards**: See how your predictions compare to other users
- **Automated Data Updates**: Daily imports of new grants from Coefficient Giving, SFF and Manifund
- **Prediction Resolution**: Automatic resolution of predictions when new grant data becomes available

## Technology Stack

### Backend
- Node.js with Express
- SQLite database
- JWT authentication
- Web scraping with Axios and Cheerio
- Scheduled tasks with node-cron

### Frontend
- React with React Router
- Recharts for data visualization
- Responsive design with custom CSS

## Installation

### Prerequisites
- Node.js (v14 or higher)
- npm or yarn

### Setup

1. Clone the repository and navigate to the project:
```bash
cd grant-trader
```

2. Set up the backend:
```bash
cd backend
npm install
cp .env.example .env
```

3. Edit `.env` and set your JWT secret:
```
JWT_SECRET=your-secure-secret-key-here
```

4. Run database migrations:
```bash
npm run migrate
```

5. (Optional) Run initial data scraping:
```bash
npm run scrape
```

6. Start the backend server:
```bash
npm run dev
```

7. In a new terminal, set up the frontend:
```bash
cd ../frontend
npm install
```

8. Start the frontend development server:
```bash
npm start
```

9. Open your browser to http://localhost:3000

## Usage

### For Users

1. **Register/Login**: Create an account or log in
2. **Browse Organizations**: Explore the market to see organizations and their grant history
3. **Make Predictions**: Click on an organization to view details and submit predictions
4. **Track Progress**: Visit "My Predictions" to see your active predictions
5. **View Profile**: Check your accuracy metrics and prediction history with charts

### For Administrators

Admin tools (merging, splitting and re-linking organizations, and grant imports) are limited to the usernames listed in the backend's `ADMIN_USERNAMES` setting (comma-separated). Register an account first, then add its username there.

#### Grant data imports

The backend imports grant data every day at 07:00 UTC, and also shortly after it starts if the last import is more than a day old:

- **Coefficient Giving**: downloads CG's grants CSV and mirrors it. CG's site sometimes refuses automated downloads; when that happens the import reports it, and an admin can download the CSV in a browser and upload it from the Admin page.
- **SFF**: reads every S-Process round on survivalandflourishing.fund, including new rounds linked from its home page.
- **Manifund**: reads all projects from Manifund's public API; each funded project is one grant whose amount is updated as it raises more.

After importing, predictions resolve once their year is over, `RESOLVE_GRACE_DAYS` (default 90) have passed, and the funder's data reaches December of that year, so a stalled source never resolves predictions to $0.

Admins can run an import and see the import history on the Admin page. `GET /api/status` shows grant counts per funder and the result of the last import. To run an import from the command line:

```bash
cd backend
npm run scrape
```

Set `DISABLE_SCHEDULER=1` to turn off scheduled imports (for local development).

## Database Schema

### Tables

- **users**: User accounts with authentication
- **organizations**: Grant recipients (one per funder)
- **grants**: Individual grants with amounts and dates
- **predictions**: User predictions with resolution status

## API Endpoints

### Authentication
- `POST /api/auth/register` - Create new account
- `POST /api/auth/login` - Login with username or email

### Status and admin
- `GET /api/status` - Grant counts per funder and the last import's result
- `GET /api/admin/imports` - Import history (admin)
- `POST /api/admin/import` - Start an import (admin)
- `POST /api/admin/import/cg-csv` - Import an uploaded Coefficient Giving CSV (admin)

### Organizations
- `GET /api/organizations` - List all organizations (with filters)
- `GET /api/organizations/:id` - Get organization details
- `GET /api/organizations/:id/grants` - Get organization grant history
- `GET /api/organizations/:id/predictions` - Get predictions for organization

### Predictions
- `POST /api/predictions` - Create new prediction (requires auth)
- `GET /api/predictions/my-predictions` - Get current user's predictions (requires auth)
- `GET /api/predictions/user/:userId` - Get user's predictions
- `PUT /api/predictions/:id` - Update prediction (requires auth)
- `DELETE /api/predictions/:id` - Delete prediction (requires auth)

### Users
- `GET /api/users/:id` - Get user profile
- `GET /api/users/:id/stats` - Get user prediction statistics

## How Predictions Work

1. **Making Predictions**: Users predict the total amount an organization will receive from a specific funder in a given year
2. **Prediction Period**: Can predict for current year + 1 through current year + 5
3. **Resolution**: After the predicted year ends, a grace period passes and the funder's data for that year is in, predictions are automatically resolved
4. **Scoring**: Error is calculated as the absolute difference between predicted and actual amounts
5. **Metrics**: User profiles show average error, percentage error, and accuracy trends over time

## Web Scraping

Importers live in `backend/scrapers/`:
- `openphil-scraper.js` - Coefficient Giving (formerly Open Philanthropy) grants CSV
- `sff-scraper.js` - SFF S-Process recommendation pages (HTML tables up to 2023, CSS grids from 2024)
- `manifund-scraper.js` - Manifund public API
- `run-scrapers.js` - Runs them all, records the run, and resolves predictions

Each importer can be re-run safely: it updates what is already stored instead of adding duplicates. If a source website changes its layout, the import for that source fails and is reported on the Admin page and at `/api/status`; the other sources still import.

## Development

### Project Structure

```
grant-trader/
├── backend/
│   ├── src/
│   │   ├── routes/        # API route handlers
│   │   ├── middleware/    # Express middleware
│   │   ├── migrations/    # Database setup
│   │   ├── database.js    # Database connection
│   │   ├── scheduler.js   # Scheduled tasks
│   │   └── server.js      # Express app
│   ├── scrapers/          # Web scrapers
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── components/    # React components
│   │   ├── App.js         # Main app component
│   │   └── index.js       # Entry point
│   ├── public/
│   └── package.json
└── README.md
```

### Adding New Features

To add support for additional funders:

1. Update database CHECK constraints in `migrations/run.js`
2. Create a new scraper in `backend/scrapers/`
3. Add the scraper to `run-scrapers.js`
4. Update frontend filters and badges

## Production Deployment

- **Frontend**: Vercel (`frontend/`), deployed with `vercel --prod`. `frontend/vercel.json` forwards `/api/*` to the backend.
- **Backend**: Render, configured by `render.yaml`. It needs a paid instance with a persistent disk: the SQLite database lives at `DATABASE_PATH` on the disk (`/var/data/database.sqlite`). On a free instance, or without the disk, every restart wipes all accounts and predictions.
- On first boot with an empty disk, the database is copied from `backend/seed.sqlite` (grant data only, no accounts).
- Backend settings: `JWT_SECRET`, `DATABASE_PATH`, `ADMIN_USERNAMES`, and optionally `RESOLVE_GRACE_DAYS`, `IMPORT_SCHEDULE`, `CG_CSV_URL` (see `backend/.env.example`).

## Security Considerations

- Change JWT_SECRET to a strong random value
- Use HTTPS in production
- Implement rate limiting on API endpoints
- Validate and sanitize all user inputs
- Regular security updates for dependencies

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Test thoroughly
5. Submit a pull request

## License

MIT License - feel free to use and modify as needed.

## Acknowledgments

- Open Philanthropy for their transparent grant data
- Survival and Flourishing Fund for their public recommendations
- The effective altruism community for inspiration

## Support

For issues, questions, or suggestions, please open an issue on GitHub.

## Future Enhancements

Potential features to add:
- Leaderboard page with top predictors
- Prediction markets with virtual currency
- More granular predictions (e.g., specific grant amounts)
- Email notifications for resolved predictions
- Export prediction data to CSV
- API for third-party integrations
- Mobile app version
- More sophisticated accuracy metrics (Brier scores, calibration)
