require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const path = require('path');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const fs = require('fs');

const app = express();

// Middleware
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['Content-Type', 'Authorization', 'Content-Length']
}));
app.use(express.json());
//app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
// Update your static files middleware to allow proper video streaming
// In your server.js (backend)
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), {
  setHeaders: (res, path) => {
    if (path.endsWith('.mp4') || path.endsWith('.webm')) {
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Accept-Ranges', 'bytes');
    }
  }
}));
mongoose.set('debug', true);

//const mongoose = require('mongoose');

const mongoOptions = {
  retryWrites: false,
  tls: true,
  authMechanism: 'SCRAM-SHA-256',
  serverSelectionTimeoutMS: 60000, // 60s instead of 30
  socketTimeoutMS: 120000,
  maxPoolSize: 20,
  minPoolSize: 2,
  heartbeatFrequencyMS: 10000
};

const connectWithRetry = async () => {
  try {
    console.log('Connecting to Cosmos DB...');
    await mongoose.connect(process.env.MONGODB_URI, mongoOptions);
    console.log('✅ Successfully connected to Cosmos DB');
  } catch (err) {
    console.error('❌ Connection failed:', err.message);
    setTimeout(connectWithRetry, 5000);
  }
};

// Database event listeners
mongoose.connection.on('connected', () => {
  console.log('✅ MongoDB connected successfully');
});

mongoose.connection.on('error', (err) => {
  console.error(`Mongoose connection error: ${err.message}`);
});

mongoose.connection.on('disconnected', () => {
  console.log('Mongoose connection disconnected');
  console.log('Attempting to reconnect...');
  connectWithRetry();
});

// Initialize connection
connectWithRetry();

// File Upload Configuration
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const filename = uniqueSuffix + path.extname(file.originalname);
    cb(null, filename);
  }
});

const fileFilter = (req, file, cb) => {
  const allowedTypes = ['video/mp4', 'video/quicktime', 'video/webm'];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Only videos are allowed.'), false);
  }
};

const upload = multer({ 
  storage,
  fileFilter,
  limits: { 
    fileSize: 100 * 1024 * 1024 // 100MB limit for videos
  }
});

// Schemas
const userSchema = new mongoose.Schema({
  username: { 
    type: String, 
    required: true, 
    unique: true,
    index: true
  },
  password: { type: String, required: true },
  role: { 
    type: String, 
    enum: ['creator', 'consumer'], 
    required: true,
    index: true
  },
  profilePicture: String,
  bio: String
}, { timestamps: true });

const mediaSchema = new mongoose.Schema({
  title: { type: String, index: true },
  publisher: String,
  producer: String,
  genre: { 
    type: String, 
    enum: ['Music', 'Comedy', 'Education', 'Gaming', 'Lifestyle', 'Other'],
    index: true
  },
  ageRating: { 
    type: String, 
    enum: ['G', 'PG', 'PG-13', 'R', 'NC-17'],
    default: 'PG'
  },
  mediaUrl: { type: String, required: true },
  thumbnailUrl: String,
  mediaType: { type: String, default: 'video' },
  duration: Number,
  userId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User',
    index: true 
  },
  views: { type: Number, default: 0 },
  likes: { type: Number, default: 0 },
  shares: { type: Number, default: 0 },
  hashtags: [{ type: String, index: true }]
}, { timestamps: true });

const commentSchema = new mongoose.Schema({
  text: String,
  userId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User',
    index: true 
  },
  mediaId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Media',
    index: true 
  },
  likes: { type: Number, default: 0 }
}, { timestamps: true });

const ratingSchema = new mongoose.Schema({
  value: { 
    type: Number, 
    min: 1, 
    max: 5,
    required: true 
  },
  userId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User',
    index: true 
  },
  mediaId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Media',
    index: true 
  }
}, { timestamps: true });

// Indexes
mediaSchema.index({ title: 'text', publisher: 'text', producer: 'text', genre: 'text', hashtags: 'text' });

const User = mongoose.model('User', userSchema);
const Media = mongoose.model('Media', mediaSchema);
const Comment = mongoose.model('Comment', commentSchema);
const Rating = mongoose.model('Rating', ratingSchema);

// Middleware
const authenticate = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ 
      success: false,
      message: 'Authentication token required' 
    });
  }

  const token = authHeader.split(' ')[1];
  
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.userId).select('-password');
    
    if (!user) {
      return res.status(401).json({ 
        success: false,
        message: 'User not found' 
      });
    }

    req.user = user;
    next();
  } catch (error) {
    return res.status(401).json({ 
      success: false,
      message: 'Invalid or expired token' 
    });
  }
};

const authorize = (role) => (req, res, next) => {
  if (req.user.role !== role) {
    return res.status(403).json({ 
      success: false,
      message: 'Unauthorized access' 
    });
  }
  next();
};

// Routes
app.post('/api/register', async (req, res) => {
  try {
    const { username, password, role } = req.body;
    
    if (!username || !password || !role) {
      return res.status(400).json({ 
        success: false,
        message: 'All fields are required' 
      });
    }

    const existingUser = await User.findOne({ username });
    if (existingUser) {
      return res.status(409).json({ 
        success: false,
        message: 'Username already exists' 
      });
    }

    const hashedPassword = await bcrypt.hash(password, 12);
    const user = new User({ 
      username, 
      password: hashedPassword, 
      role 
    });

    await user.save();

    const token = jwt.sign(
      { userId: user._id }, 
      process.env.JWT_SECRET, 
      { expiresIn: '24h' }
    );

    res.status(201).json({ 
      success: true,
      message: 'User registered successfully',
      token,
      user: {
        id: user._id,
        username: user.username,
        role: user.role
      }
    });

  } catch (error) {
    console.error('Registration error:', error);
    res.status(500).json({ 
      success: false,
      message: 'Server error during registration' 
    });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    
    if (!username || !password) {
      return res.status(400).json({ 
        success: false,
        message: 'Username and password are required' 
      });
    }

    const user = await User.findOne({ username });
    
    if (!user) {
      return res.status(401).json({ 
        success: false,
        message: 'Invalid credentials' 
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ 
        success: false,
        message: 'Invalid credentials' 
      });
    }

    const token = jwt.sign(
      { userId: user._id }, 
      process.env.JWT_SECRET, 
      { expiresIn: '24h' }
    );

    res.json({ 
      success: true,
      token,
      role: user.role,
      user: {
        id: user._id,
        username: user.username,
        role: user.role,
        profilePicture: user.profilePicture
      }
    });

  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ 
      success: false,
      message: 'Server error during login' 
    });
  }
});


app.post('/api/media', authenticate, authorize('creator'), upload.single('media'), async (req, res) => {
  try {
    const { title, publisher, producer, genre, ageRating, hashtags } = req.body;
    console.log('Body fields:', req.body);
    
    if (!req.file) {
      return res.status(400).json({ 
        success: false,
        message: 'No video file uploaded' 
      });
    }

    const media = new Media({
      title,
      publisher,
      producer,
      genre,
      ageRating,
      mediaUrl: `/uploads/${req.file.filename}`,
      mediaType: 'video',
      userId: req.user._id,
      hashtags: hashtags ? hashtags.split(',').map(tag => tag.trim()) : []
    });

    await media.save();
    
    // Move the populatedMedia code inside this try block
    const populatedMedia = await Media.findById(media._id)
      .populate('userId', 'username profilePicture');

    res.status(201).json({ 
      success: true,
      message: 'Video uploaded successfully',
      media: populatedMedia
    });

  } catch (error) {
    console.error('Upload error:', error);
    if (req.file) {
      fs.unlinkSync(path.join(uploadDir, req.file.filename));
    }
    res.status(500).json({ 
      success: false,
      message: error.message 
    });
  }
});


app.get('/api/media/latest', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 12;
    const sort = req.query.sort || '-createdAt';
    
    const videos = await Media.find()
      .sort(sort)
      .limit(limit)
      .populate('userId', 'username profilePicture');

    res.json({
      success: true,
      count: videos.length,
      data: videos
    });
  } catch (error) {
    console.error('Error fetching latest videos:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch latest videos'
    });
  }
});

// app.get('/api/media', async (req, res) => {
//   try {
//     console.log('Fetching all media...'); // Debug log
//     const media = await Media.find().populate('userId', 'username');
//     console.log('Found media:', media.length); // Debug log
//     res.json(media);
//   } catch (error) {
//     console.error('Media fetch error:', error);
//     res.status(500).json({ message: error.message });
//   }
// });

// In your media routes (server.js)
//here
app.get('/api/media', async (req, res) => {
  try {
    // Add timeout handling
    // const timeoutPromise = new Promise((_, reject) => 
    //   setTimeout(() => reject(new Error('Database operation timeout')), 25000)
    // );
     const media = await Media.find().populate('userId', 'username');
    console.log('Media found:', media.length); // Add this line
    res.json(media);
  } catch (error) {
    console.error('Media fetch error:', error);
    res.status(500).json({ 
      success: false,
      message: error.message.includes('timeout') 
        ? 'Database operation timed out' 
        : 'Error fetching media'
    });
  }
});

app.get('/api/media/search', async (req, res) => {
  try {
    const query = req.query.q;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const skip = (page - 1) * limit;

    if (!query) {
      return res.status(400).json({ 
        success: false,
        message: 'Search query is required' 
      });
    }

    const videos = await Media.find({ $text: { $search: query } })
      .skip(skip)
      .limit(limit)
      .populate('userId', 'username profilePicture');

    const total = await Media.countDocuments({ $text: { $search: query } });

    res.json({
      success: true,
      videos,
      total,
      page,
      pages: Math.ceil(total / limit)
    });
  } catch (error) {
    res.status(500).json({ 
      success: false,
      message: error.message 
    });
  }
});

app.get('/api/media/:id', async (req, res) => {
  try {
    const video = await Media.findByIdAndUpdate(
      req.params.id,
      { $inc: { views: 1 } },
      { new: true }
    ).populate('userId', 'username profilePicture');

    if (!video) {
      return res.status(404).json({ 
        success: false,
        message: 'Video not found' 
      });
    }

    res.json({ 
      success: true,
      video 
    });
  } catch (error) {
    res.status(500).json({ 
      success: false,
      message: error.message 
    });
  }
});

// Comments
app.post('/api/media/:id/comments', authenticate, async (req, res) => {
  try {
    const comment = new Comment({
      text: req.body.text,
      userId: req.user._id, // From authentication middleware
      mediaId: req.params.id
    });

    await comment.save();
    
    // Populate the user data before sending response
    const populatedComment = await Comment.findById(comment._id)
      .populate('userId', 'username _id');

    res.status(201).json({ 
      success: true,
     // data: populatedComment
           comment: populatedComment   // 👈 change from "data" to "comment"

    });
  } catch (error) {
    res.status(400).json({ 
      success: false,
      message: error.message 
    });
  }
});


app.get('/api/media/:id/comments', async (req, res) => {
  try {
    const comments = await Comment.find({ mediaId: req.params.id })
      .sort({ createdAt: -1 })
      .populate('userId', 'username _id'); // Explicitly populate username and _id

    res.json({ 
      success: true,
      data: comments
    });
  } catch (error) {
    res.status(500).json({ 
      success: false,
      message: error.message 
    });
  }
});



// Ratings
app.post('/api/media/:id/ratings', authenticate, async (req, res) => {
  try {
    const existingRating = await Rating.findOne({
      userId: req.user._id,
      mediaId: req.params.id
    });

    if (existingRating) {
      existingRating.value = req.body.value;
      await existingRating.save();
    } else {
      const rating = new Rating({
        value: req.body.value,
        userId: req.user._id,
        mediaId: req.params.id
      });
      await rating.save();
    }

    const ratings = await Rating.find({ mediaId: req.params.id });
    const averageRating = ratings.reduce((sum, rating) => sum + rating.value, 0) / ratings.length;

    res.json({ 
      success: true,
      averageRating 
    });
  } catch (error) {
    res.status(400).json({ 
      success: false,
      message: error.message 
    });
  }
});

// User Profile
app.get('/api/users/:id', async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .select('-password');

    if (!user) {
      return res.status(404).json({ 
        success: false,
        message: 'User not found' 
      });
    }

    const videos = await Media.find({ userId: user._id })
      .sort({ createdAt: -1 });

    res.json({ 
      success: true,
      user,
      videos
    });
  } catch (error) {
    res.status(500).json({ 
      success: false,
      message: error.message 
    });
  }
});

// Health Check
app.get('/api/health', (req, res) => {
  const status = mongoose.connection.readyState === 1 ? 
    'Database connected' : 'Database disconnected';
  
  res.json({
    status: 'API is running',
    database: status,
    timestamp: new Date().toISOString()
  });
});

// Error Handling
app.use((err, req, res, next) => {
  console.error('Server error:', err.stack);
  
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ 
      success: false,
      message: err.message 
    });
  }

  res.status(500).json({ 
    success: false,
    message: 'Internal server error' 
  });
});

// Server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Upload directory: ${uploadDir}`);
  console.log(`Cosmos DB connection: ${process.env.MONGODB_URI}`);
});

// Add this route before error handlers


// Add this for debugging all requests
app.use((req, res, next) => {
  console.log(`Incoming request: ${req.method} ${req.path}`);
  next();
});