import asyncio
import hashlib
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, update

from app.core.database import AsyncSessionLocal as async_session_maker
from app.core.security import get_password_hash
from app.models.user import User

async def reset_admin_password():
    new_password = "Admin@1234!" # You can change this to whatever you want
    
    # 1. Simulate what the frontend does (SHA-512 hex string)
    sha512_hash = hashlib.sha512(new_password.encode('utf-8')).hexdigest()
    
    # 2. Simulate what the backend does (bcrypt the SHA-512 string)
    final_bcrypt_hash = get_password_hash(sha512_hash)
    
    # 3. Update the database
    async with async_session_maker() as session:
        # Find the admin user (assuming username is 'admin')
        result = await session.execute(select(User).where(User.username == 'admin'))
        admin_user = result.scalar_one_or_none()
        
        if not admin_user:
            print("Admin user not found! Make sure the username is 'admin'.")
            return
            
        admin_user.hashed_password = final_bcrypt_hash
        await session.commit()
        print(f"✅ Successfully updated password for user '{admin_user.username}' to '{new_password}'")

if __name__ == "__main__":
    asyncio.run(reset_admin_password())
