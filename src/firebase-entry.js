// The parts of the Firebase SDK the app uses. `npm run build:firebase`
// bundles this into vendor/firebase.js so the site needs no other CDN.
export { initializeApp } from 'firebase/app';
export {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendPasswordResetEmail, updateProfile, signOut, deleteUser, connectAuthEmulator,
  reauthenticateWithCredential, EmailAuthProvider
} from 'firebase/auth';
export {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  collection, collectionGroup, doc, query, where, orderBy, limit, onSnapshot, getDoc, getDocs, setDoc, updateDoc,
  deleteDoc, writeBatch, increment, arrayUnion, arrayRemove, deleteField, Timestamp
} from 'firebase/firestore';
